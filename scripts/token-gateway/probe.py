#!/usr/bin/env python3
"""Single-request interactive probe. No proxy, redirects, retries or saved keys."""

import argparse
from contextlib import closing
import getpass
import http.client
import json
from pathlib import Path
import socket
import ssl
import sys
import time
import warnings


HOST = "token.72602.space"
ENTRIES = {"47": "47.110.67.161", "115": "115.29.224.174", "120": "120.55.74.105"}
LEAVES = {
    "115": Path.home() / ".local/state/token-secondary/acme/state/current-cert.pem",
    "120": Path.home() / ".local/state/token-wrq/current-cert.pem",
}


class PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, entry):
        self.ip = ENTRIES[entry]
        # All clients verify the public CA and TLS hostname. The deployment
        # host additionally checks the exact leaf recorded by its ACME timer.
        pinned = entry in LEAVES and socket.gethostname() == "72602-minipc"
        self.leaf = ssl.PEM_cert_to_DER_cert(LEAVES[entry].read_text()) if pinned else None
        super().__init__(HOST, timeout=120, context=ssl.create_default_context())

    def connect(self):
        raw = socket.create_connection((self.ip, 443), timeout=8)
        try:
            self.sock = self._context.wrap_socket(raw, server_hostname=HOST)
        except Exception:
            raw.close()
            raise
        if self.sock.getpeername()[0] != self.ip or (
            self.leaf is not None and self.sock.getpeercert(binary_form=True) != self.leaf
        ):
            self.close()
            raise SystemExit("未匹配指定入口证书，已中止。")
        self.sock.settimeout(self.timeout)


def payload(model, protocol, pad):
    data = {"model": model, "stream": True}
    if protocol == "chat":
        data.update(messages=[{"role": "user", "content": "只回复 OK。"}], max_tokens=128)
        path = "/v1/chat/completions"
    else:
        data.update(input="只回复 OK。", max_output_tokens=128)
        path = "/v1/responses"
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    if pad:
        # Legal insignificant JSON whitespace, not a long model prompt.
        body = body.ljust(32 * 1024, b" ")
    return path, body


def require_ok(response):
    if response.status != 200:
        raise SystemExit(f"HTTP {response.status}，未自动重试。")


def receive(response, start):
    require_ok(response)
    if response.getheader("Content-Type", "").split(";")[0].strip() != "text/event-stream":
        raise SystemExit("未收到 SSE 流。")
    first = None
    text = []
    done = False
    usage = None
    for line in response:
        if not line.startswith(b"data:"):
            continue
        chunk = line[5:].strip()
        if not chunk:
            continue
        if chunk == b"[DONE]":
            done = True
            break
        event = json.loads(chunk)
        kind = event.get("type")
        if event.get("error") or kind in ("error", "response.failed", "response.incomplete"):
            raise SystemExit("模型端报告流式请求失败或未完成。")
        if kind == "response.completed":
            done = True
        usage = event.get("usage") or (event.get("response") or {}).get("usage") or usage
        for choice in event.get("choices") or []:
            if choice.get("finish_reason") in ("length", "content_filter"):
                raise SystemExit("模型输出被截断或过滤。")
            delta = (choice.get("delta") or {}).get("content")
            if delta:
                text.append(delta)
        if kind == "response.output_text.delta" and event.get("delta"):
            text.append(event["delta"])
        if text and first is None:
            first = time.monotonic() - start
        if done:
            break
    if not done or first is None:
        raise SystemExit("未收到完整的模型文本和 SSE 结束事件。")
    print(f"SSE 完成，首字 {first:.3f}s，耗时 {time.monotonic()-start:.3f}s，回复为 OK：{''.join(text).strip() == 'OK'}")
    if isinstance(usage, dict) and isinstance(usage.get("total_tokens"), int):
        print("总 tokens：", usage["total_tokens"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--entry", choices=ENTRIES, required=True, help="固定访问的目标入口")
    parser.add_argument("--protocol", choices=["chat", "responses"], default="chat")
    parser.add_argument("--pad", action="store_true", help="填充 JSON 空白至 32 KiB，达到压缩门槛")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--list", action="store_true", help="列出此 Key 可见的模型")
    action.add_argument("--call", action="store_true", help="发送一次可能计费的真实推理")
    parser.add_argument("--model", help="已确认可用的模型 ID；省略则交互选择")
    args = parser.parse_args()
    if args.model and not args.call:
        parser.error("--model 仅适用于 --call")
    with closing(PinnedHTTPS(args.entry)) as client:
        client.request("GET", "/health")
        with client.getresponse() as res:
            require_ok(res)
            if json.loads(res.read(16384)).get("status") != "ok":
                raise SystemExit("健康检查未通过。")
        print(f"{HOST} → {client.ip}  TLS 校验通过，/health 200")
        if not (args.list or args.call):
            return
        if not sys.stdin.isatty() or not sys.stdout.isatty():
            raise SystemExit("请输入交互终端，不支持从文件或管道读取凭据。")
        warnings.simplefilter("error", getpass.GetPassWarning)
        key = getpass.getpass("Sub2API 用户 API Key（输入不回显）：").strip()
        if not key or not key.isascii() or not key.isprintable() or " " in key or key.startswith("tt-"):
            raise SystemExit("请提供有效的 Sub2API 用户 Key。")
        headers = {"Authorization": "Bearer " + key}
        model = args.model
        if not model:
            client.request("GET", "/v1/models", headers=headers)
            with client.getresponse() as res:
                require_ok(res)
                models = [m["id"] for m in json.loads(res.read(2 << 20))["data"] if isinstance(m.get("id"), str)]
            for i, name in enumerate(models, 1):
                print(i, json.dumps(name, ensure_ascii=True))
            if args.list:
                return
            selected = input("请选择支持所选协议的模型编号（回车取消）：").strip()
            if not selected.isdigit() or not 1 <= int(selected) <= len(models):
                raise SystemExit("已取消。")
            model = models[int(selected)-1]
        path, body = payload(model, args.protocol, args.pad)
        print(f"入口 {client.ip}  {path}  请求体 {len(body)} 字节")
        if input("发送一次可能计费的模型请求？输入 yes 确认：").strip() != "yes":
            return
        # Discard a potentially idle connection after interactive selection.
        client.close()
        headers.update({"Content-Type": "application/json", "Accept": "text/event-stream"})
        start = time.monotonic()
        client.request("POST", path, body, headers)
        with client.getresponse() as res:
            receive(res, start)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        sys.exit("已取消。")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, http.client.HTTPException, getpass.GetPassWarning) as err:
        sys.exit(f"检测失败（{type(err).__name__}），请检查入口窗口和协议；未自动重试。")
