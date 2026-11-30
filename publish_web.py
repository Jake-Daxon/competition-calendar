"""Publish only the public snapshot after an explicitly requested scan."""

from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from urllib.error import URLError
from urllib.request import Request, urlopen
from uuid import uuid4
from xml.etree import ElementTree

import calendar_app as app
from export_web import build_public_data, export_html, public_frontend
from receive_feedback import feedback_settings


PUBLIC_URL = "https://calendar.daxon.xin/"
BUCKET = "daxon-calendar-hk"
REGION = "cn-hongkong"
CONFIG = Path.home() / ".ynu-calendar-oss"
SNAPSHOT_ELEMENT = re.compile(r'<script type="application/json" id="public-calendar-data">(.*?)</script>', re.S)
MAX_PAGE = 8 * 1024 * 1024


class PublicationError(Exception):
    pass


def read_website():
    request = Request(PUBLIC_URL + "?verify=" + uuid4().hex, headers={"Cache-Control": "no-cache"})
    with urlopen(request, timeout=12) as response:
        if response.geturl() != request.full_url:
            raise PublicationError("公开网址发生跳转，未继续使用该网页。")
        page = response.read(MAX_PAGE + 1)
    match = SNAPSHOT_ELEMENT.search(page.decode("utf-8")) if len(page) <= MAX_PAGE else None
    if not match:
        raise PublicationError("公开网页没有可识别的日历数据，未覆盖线上文件。")
    return json.loads(match[1])


def release_changes(previous, current):
    old = {event["id"]: event for event in previous["events"]}
    new = {event["id"]: event for event in current["events"]}
    if old.keys() - new.keys():
        raise PublicationError("本机缺少线上已有的赛程，已停止发布以防遗漏。")
    changes = []
    for key, event in new.items():
        before = old.get(key)
        if before and before.get("updated", "") > event.get("updated", ""):
            raise PublicationError("线上有比本机更新的官方赛程，已停止覆盖。")
        if event["kind"] != "deadline" or event["stage"] > 1:
            continue
        group = current["series"][event["series"]]
        before_date = app.display_date(before) if before else ""
        after_date = app.display_date(event)
        if before_date != after_date:
            changes.append(dict(title=group["short"] + " · " + event["label"], before=before_date,
                                after=after_date, url=group.get("url", "")))
    return changes


def revision_for(snapshot, *, frontend=None):
    content = {key: snapshot[key] for key in ("catalog", "forecast", "events", "series")}
    content["feedback_url"] = snapshot.get("feedback_url", "")
    content["public_scan"] = snapshot.get("public_scan")
    content["public_history"] = snapshot.get("public_history", [])
    digest = sha256(json.dumps(content, ensure_ascii=False, sort_keys=True).encode("utf-8"))
    digest.update((public_frontend() if frontend is None else frontend).encode("utf-8"))
    return digest.hexdigest()


def oss_command(tool, command, arguments=()):
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    # Use the app-specific config and keep credentials out of command arguments and logs.
    credentials = {"OSS_ACCESS_KEY_ID", "OSS_ACCESS_KEY_SECRET", "OSS_SESSION_TOKEN",
                   "ALIBABA_CLOUD_ACCESS_KEY_ID", "ALIBABA_CLOUD_ACCESS_KEY_SECRET", "ALIBABA_CLOUD_SECURITY_TOKEN"}
    env = {key: value for key, value in os.environ.items() if key.upper() not in credentials}
    result = subprocess.run(
        [str(tool), "api", command, "--bucket", BUCKET, "--key", "index.html",
         "--config-file", str(CONFIG), "--region", REGION, "--ignore-env-var", *arguments],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=40, **options,
    )
    if result.returncode:
        output = result.stdout + result.stderr
        if any(code in output for code in (b"AccessDenied", b"InvalidAccessKeyId", b"SignatureDoesNotMatch")):
            raise PublicationError("OSS 拒绝操作，请检查日历专用凭证和首页权限。")
        raise PublicationError("OSS 未确认操作，下一次手动检查会重新核对。")
    return result.stdout


def upload(tool, path):
    # An overwrite defaults to the bucket ACL. Preserve an explicit object ACL.
    response = oss_command(tool, "get-object-acl")
    match = re.search(rb"<AccessControlPolicy(?:\s[^>]*)?>.*?</AccessControlPolicy>", response, re.S)
    acl = ElementTree.fromstring(match[0]).findtext("AccessControlList/Grant") if match else None
    if acl not in {"default", "private", "public-read"}:
        raise PublicationError("无法安全确认首页现有访问权限，未覆盖线上文件。")
    arguments = ["--body", "file://"+path.as_posix(), "--content-type", "text/html; charset=utf-8",
                 "--cache-control", "no-cache"]
    if acl != "default":
        arguments.extend(("--object-acl", acl))
    oss_command(tool, "put-object", arguments)


def publish(scan_id=None, *, frontend_only=False):
    if not CONFIG.is_file():
        return "unconfigured", "本机尚未配置 OSS 发布凭证。手机网页仍使用上次发布的数据。", None
    local_tool = app.ROOT / "data" / "oss-tools" / "ossutil.exe"
    tool = local_tool if local_tool.is_file() else shutil.which("ossutil")
    if not tool:
        return "unconfigured", "本机找不到阿里云 ossutil。手机网页仍使用上次发布的数据。", None
    try:
        previous = read_website()
        if frontend_only:
            current = previous.copy()
        else:
            current = build_public_data(scan_id)
            if not current.get("public_scan") and previous.get("public_scan"):
                current["public_scan"] = previous["public_scan"]
            history = {entry["at"]: entry for entry in previous.get("public_history", [])}
            history.update((entry["at"],entry) for entry in current["public_history"])
            current["public_history"] = [history[stamp] for stamp in sorted(history,reverse=True)]
            current["feedback_url"] = feedback_settings().get("url") or previous.get("feedback_url", "")
        frontend = public_frontend()
        revision = revision_for(current, frontend=frontend)
        last_release = previous.get("publication", {})
        if last_release.get("revision") == revision:
            return "unchanged", "公开赛程与公告检查记录已是最新。", dict(last_release,scan=previous.get("public_scan"))
        changes = release_changes(previous, current)
        # A layout-only publish must keep the last readable summary and its seen marker.
        if changes or not last_release:
            release = dict(id=revision, at=app.now().isoformat(), changes=changes)
        else:
            release = dict(id=last_release.get("id", last_release.get("revision")),
                           at=last_release["at"], changes=last_release.get("changes", []))
        current["publication"] = dict(release, revision=revision)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "index.html"
            export_html(path, current, frontend=frontend)
            upload(tool, path)
        for _ in range(2):
            online = read_website()
            verified = online.get("publication", {})
            if verified.get("revision") == revision:
                return "published", "已同步最新公告检查记录，并核对手机网页上线版本。", dict(verified,scan=online.get("public_scan"))
        return "unverified", "OSS 已接收上传，但公开网址暂未读到新版。下一次手动检查会重新核对。", None
    except PublicationError as error:
        return "failed", str(error), None
    except (OSError, URLError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError, AttributeError,
            ElementTree.ParseError):
        return "failed", "未能完成手机网页同步。请检查网络或 OSS 配置，下一次手动检查会重试。", None
