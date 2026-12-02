"""Raw Session events retain a turn an edit withdrew while the SDK reads the replacement reply."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from deepseek_harness import DeepSeekHarness


EXPECTED_ROOT = Path(__file__).parent / "expected"
ROLLBACK = "turn/rollback"


def test_an_ignorable_turn_rollback_passes_through_and_the_replacement_reply_is_final(
    tmp_path: Path,
) -> None:
    expected = json.loads((EXPECTED_ROOT / "turn-rollback-projection.json").read_text(encoding="utf-8"))
    scripted = [{"type": "turn/start", "seq": 1, "data": {"turn": 2}},
                {"type": "user/message", "seq": 2, "data": {
                    "id": "edited", "role": "user", "content": [{"type": "text", "text": "edited prompt"}],
                    "source": {"kind": "user"}}},
                {"type": "turn/start", "seq": 3, "data": {"turn": 3}},
                *expected["rollbackEvents"]]
    script = tmp_path / "rollback_runtime.py"
    script.write_text(
        """
import json
import os
import sys

def notify(method, params):
    print(json.dumps({"jsonrpc": "2.0", "method": method, "params": params}), flush=True)

for line in sys.stdin:
    message = json.loads(line)
    if message["method"] == "initialize":
        print(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                          "result": {"serverInfo": {"name": "rollback-fixture"}}}), flush=True)
        continue
    if message["method"] == "session/query":
        session_id = message["params"]["sessionId"]
        notify("session.event", {"sessionId": session_id, "event": {
            "type": "agent/inbox/spliced", "seq": 0, "time": 0,
            "data": {"target": "next-turn", "start": 0, "inserted": [{"id": "edited"}]}}})
        notify("session.status", {"sessionId": session_id, "status": "running"})
        print(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                          "result": {"kind": "prompt", "messageId": "edited"}}), flush=True)
        for event in json.loads(os.environ["ROLLBACK_EVENTS"]):
            notify("session.event", {"sessionId": session_id,
                                     "event": {**event, "seq": event["seq"], "time": 0}})
        notify("session.event", {"sessionId": session_id, "event": {
            "type": "assistant/message", "seq": 10, "time": 0,
            "data": {"message": {"role": "assistant", "content": [{"type": "text", "text": "replacement reply"}]}}}})
        notify("session.event", {"sessionId": session_id, "event": {
            "type": "turn/end", "seq": 11, "time": 0, "data": {"turn": 2, "reason": {"kind": "completed"}}}})
        notify("session.status", {"sessionId": session_id, "status": "idle"})
        continue
    if message["method"] == "shutdown":
        print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": {}}), flush=True)
        break
    raise RuntimeError("Unexpected protocol method")
""".strip(), encoding="utf-8",
    )
    with DeepSeekHarness(
        _launch_args=(sys.executable, str(script)), cwd=str(tmp_path),
        env={"ROLLBACK_EVENTS": json.dumps(scripted)},
    ) as harness:
        result = harness.run([{"type": "text", "text": "edited prompt"}], session_id="sdk-rollback")
    projection = {
        "finalResponse": result.final_response,
        "finishReason": result.finish_reason,
        "rollbackEvents": [event for event in result.events if event["type"] == ROLLBACK],
        "assistantTexts": [block["text"] for event in result.events if event["type"] == "assistant/message"
                           for block in event["data"]["message"]["content"] if block["type"] == "text"],
    }
    assert projection == expected
    assert projection["rollbackEvents"][0]["ignorable"] is True
