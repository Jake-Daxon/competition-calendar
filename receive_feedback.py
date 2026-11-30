"""Pull the private feedback inbox only during a manually requested scan."""

import json
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


CONFIG = Path.home() / ".ynu-calendar-feedback.json"


def feedback_settings():
    try:
        settings = json.loads(CONFIG.read_text(encoding="utf-8-sig"))
        url = urlsplit(settings["url"])
        if (url.scheme == "https" and url.hostname and url.hostname.endswith(".fcapp.run")
                and not (url.username or url.password or url.query or url.fragment)
                and len(settings["token"]) >= 32 and settings["token"].isascii()):
            return settings
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        pass
    return {}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def pull(cursor=""):
    settings = feedback_settings()
    if not settings:
        return "未配置意见反馈接收。", [], ""
    opener = build_opener(NoRedirect())
    items = []
    cursors = {cursor}
    try:
        for _ in range(5):
            request = Request(settings["url"]+"?"+urlencode({"cursor":cursor}),
                              headers={"Authorization":"Bearer "+settings["token"]})
            with opener.open(request, timeout=10) as response:
                page = json.loads(response.read(256*1024+1))
            for item in page["items"]:
                if (isinstance(item["id"], str) and len(item["id"]) == 32
                        and isinstance(item["message"], str) and 1 <= len(item["message"]) <= 500
                        and isinstance(item["received"], str) and len(item["received"]) <= 40):
                    items.append(item)
            cursor = page["next"]
            if not cursor:
                return "已检查意见反馈。", items, ""
            if cursor in cursors:
                raise ValueError("Feedback continuation did not advance")
            cursors.add(cursor)
        return "已收取一批意见，下次手动更新时会继续收取。", items, cursor
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        pass
    return "未能读取全部意见，已收到的意见会保留，下次手动更新时重试。", items, ""
