"""Alibaba Cloud FC HTTP handler for the public calendar's feedback inbox."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from hmac import compare_digest
import json
import os
import re


ORIGIN = "https://calendar.daxon.xin"
PREFIX = "calendar-feedback/"
BEIJING = timezone(timedelta(hours=8))


def response(status, data, *, cors=False):
    headers = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
    if cors:
        headers["Access-Control-Allow-Origin"] = ORIGIN
    return {"statusCode": status, "headers": headers, "body": json.dumps(data, ensure_ascii=False)}


def storage():
    import oss2
    auth = oss2.StsAuth(os.environ["ALIBABA_CLOUD_ACCESS_KEY_ID"],
                       os.environ["ALIBABA_CLOUD_ACCESS_KEY_SECRET"],
                       os.environ["ALIBABA_CLOUD_SECURITY_TOKEN"])
    return oss2.Bucket(auth, "https://oss-cn-hongkong-internal.aliyuncs.com", "daxon-calendar-hk")


def handler(event, context):
    request = json.loads(event)
    headers = {key.lower(): value for key, value in request.get("headers", {}).items()}
    method = request["requestContext"]["http"]["method"]
    inbox_key = os.environ.get("INBOX_TOKEN", "")
    if len(inbox_key) < 32:
        return response(503, {"error": "unavailable"}, cors=True)
    if method == "POST":
        if headers.get("origin") != ORIGIN:
            return response(403, {"error": "origin"})
        raw = request.get("body", "")
        if request.get("isBase64Encoded") or len(raw) > 4096:
            return response(400, {"error": "message"}, cors=True)
        try:
            draft = json.loads(raw)
            message_id = draft["id"]
            message = draft["message"].strip()
            if not re.fullmatch(r"[0-9a-f]{32}", message_id) or not 1 <= len(message) <= 500:
                raise ValueError()
        except (KeyError, ValueError, TypeError, AttributeError):
            return response(400, {"error": "message"}, cors=True)
        record = {"id": message_id, "received": datetime.now(BEIJING).isoformat(), "message": message}
        try:
            storage().put_object(PREFIX+message_id+".json", json.dumps(record, ensure_ascii=False).encode("utf-8"),
                                 headers={"x-oss-object-acl": "private", "x-oss-forbid-overwrite": "true"})
        except Exception as error:
            if getattr(error,"code",None) != "FileAlreadyExists":
                raise
        return response(201, {"accepted": True}, cors=True)
    if method != "GET":
        return response(405, {"error": "method"})

    expected = ("Bearer "+inbox_key).encode("utf-8")
    if not compare_digest(headers.get("authorization", "").encode("utf-8"), expected):
        return response(401, {"error": "unauthorized"})
    query = request.get("queryParameters") or {}
    cursor = query.get("cursor", "")
    if len(cursor) > 1024:
        return response(400, {"error": "cursor"})
    bucket = storage()
    listing = bucket.list_objects_v2(prefix=PREFIX, continuation_token=cursor, max_keys=30)
    keys = [item.key for item in listing.object_list if re.fullmatch(PREFIX+r"[0-9a-f]{32}\.json", item.key)]
    with ThreadPoolExecutor(max_workers=5) as pool:
        items = list(pool.map(lambda key: json.loads(bucket.get_object(key).read(8192)), keys))
    return response(200, {"items": items, "next": listing.next_continuation_token if listing.is_truncated else ""})
