---
id: llm-app-chat
order: 4
track: { ko: LLM App, en: LLM App }
title:
  ko: LLM App 1 · Chat
  en: LLM App 1 · Chat
subtitle:
  ko: 질문을 보내고 JSON Schema 로 답을 받아 검증한 뒤 화면에 표시합니다
  en: Send a question, take the answer as strict JSON Schema and render only what passes validation
level:
  ko: 기초
  en: Beginner
runtime: python
runTimeout: 90
panels: [completion, output]
entry: app.py
completion:
  mode: mock
  baseUrl: ''
  model: gpt-4.1-mini
  system: 한국어로 초보자도 이해할 수 있게 짧게 답한다.
  user: 샌드위치 한 개가 4,000원이야. 두 개면 얼마야?
files:
  openai_client.py: |
    """수업용 OpenAI 호환 클라이언트 — 1장 Chat.

    같은 함수가 두 가지로 동작합니다.

    * Mock Mode — 네트워크를 쓰지 않습니다. 보낸 요청 JSON 을 읽고, 질문 속 금액과
      개수를 계산해 응답을 만드는 수업용 모의 모델입니다. 요청이 규칙에 어긋나면
      실제 API 처럼 HTTP 400 오류를 돌려줍니다.
    * Live Mode — 오른쪽 Chat Completion 패널의 Base URL 로 진짜
      POST /chat/completions 를 보냅니다. response_format·tools·image_url 도 그대로
      전달되므로, 키만 넣으면 이 장의 코드가 실제 모델에서도 돌아갑니다.

    Base URL·API Key·Model ID·프롬프트는 패널에서 실행할 때 환경 변수로 들어옵니다.
    키는 이 파일에도, 저장 세션에도 남지 않습니다.
    """

    import json
    import os
    import re

    MODE = (os.environ.get("LLM_MODE") or "mock").strip().lower()
    BASE_URL = (os.environ.get("LLM_BASE_URL") or "").strip()
    API_KEY = os.environ.get("LLM_API_KEY") or ""
    MODEL = (os.environ.get("LLM_MODEL") or "").strip()
    SYSTEM = os.environ.get("LLM_SYSTEM") or ""
    QUESTION = os.environ.get("LLM_USER") or "샌드위치 한 개가 4,000원이야. 두 개면 얼마야?"
    REQUEST_TIMEOUT = 45

    # Mock Mode 는 모델 이름이 없어도 연습할 수 있습니다. Live Mode 는 필수입니다.
    if not MODEL:
        MODEL = "classroom-mock-1" if MODE != "live" else ""


    class ApiError(RuntimeError):
        """HTTP 오류와 모의 400 응답을 같은 모양으로 알립니다."""


    # ── 설정 읽기 ────────────────────────────────────────────────────────────────

    def mask_key(key=None):
        """키를 화면에 보여 줄 때 쓰는 가림 처리입니다."""
        value = API_KEY if key is None else key
        if not value:
            return "(비어 있음)"
        if len(value) <= 8:
            return "•" * len(value)
        return value[:4] + "••••" + value[-4:]


    def endpoint(base_url=None):
        """Base URL 뒤에 /chat/completions 를 붙인 최종 주소."""
        base = (BASE_URL if base_url is None else base_url).rstrip("/")
        if not base:
            return "mock://classroom/chat/completions" if MODE != "live" else ""
        if base.endswith("/chat/completions"):
            return base
        return base + "/chat/completions"


    # ── 요청 만들기 ──────────────────────────────────────────────────────────────

    def json_schema(name, schema):
        """OpenAI 의 strict JSON Schema 응답 형식."""
        return {
            "type": "json_schema",
            "json_schema": {"name": name, "strict": True, "schema": schema},
        }


    def build_request(
        messages,
        *,
        response_format=None,
        temperature=None,
        max_tokens=None,
    ):
        """HTTP 요청의 주소·헤더·본문을 dict 로 만듭니다."""
        body = {"model": MODEL, "messages": messages}
        if response_format is not None:
            body["response_format"] = response_format
        if temperature is not None:
            body["temperature"] = temperature
        if max_tokens is not None:
            body["max_tokens"] = max_tokens

        headers = {"Content-Type": "application/json"}
        if API_KEY:
            headers["Authorization"] = "Bearer " + API_KEY
        return {"method": "POST", "url": endpoint(), "headers": headers, "body": body}


    # ── 패널에 남기는 기록 ───────────────────────────────────────────────────────

    def _trace(kind, data):
        path = os.environ.get("CP_TRACE_PATH")
        if not path:
            return
        try:
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(json.dumps({"kind": kind, "data": data}, ensure_ascii=False) + "\n")
        except OSError:
            pass


    def trace_step(label, ok=True, detail=""):
        """오른쪽 패널의 '단계' 탭에 처리 순서 한 줄을 남깁니다."""
        _trace("step", {"label": label, "ok": bool(ok), "detail": str(detail)})


    def shorten_data_url(value):
        """Base64 사진은 기록에 통째로 남기지 않고 길이만 보여 줍니다."""
        if isinstance(value, str) and value.startswith("data:"):
            header = value.split(",", 1)[0] + "," if "," in value else value[:24]
            return header + f"[Base64 {len(value):,}자 생략]"
        return value


    def _shorten(value):
        if isinstance(value, str):
            return shorten_data_url(value)
        if isinstance(value, list):
            return [_shorten(item) for item in value]
        if isinstance(value, dict):
            return {key: _shorten(item) for key, item in value.items()}
        return value


    def safe_request(request):
        """기록에 남기기 전에 Authorization 헤더와 Base64 사진을 가립니다."""
        safe = json.loads(json.dumps(request, ensure_ascii=False))
        auth = safe.get("headers", {}).get("Authorization")
        if auth:
            safe["headers"]["Authorization"] = "Bearer " + mask_key()
        return _shorten(safe)


    # ── 호출 ────────────────────────────────────────────────────────────────────

    async def complete(messages, **options):
        """messages 를 보내고 chat.completion 응답 dict 를 돌려줍니다."""
        request = build_request(messages, **options)
        _trace("request", safe_request(request))
        if MODE != "live":
            return _mock_complete(request)
        return await _live_complete(request)


    async def _live_complete(request):
        """브라우저에서 실제 제공자에게 POST 합니다."""
        if not request["url"]:
            raise ApiError("Live Mode 에는 Base URL 이 필요합니다. 오른쪽 패널에서 입력하세요.")
        if not request["body"]["model"]:
            raise ApiError("Live Mode 에는 Model ID 가 필요합니다. 오른쪽 패널에서 입력하세요.")
        import asyncio

        try:
            from pyodide.http import pyfetch
        except ImportError:
            raise ApiError("실제 요청은 브라우저의 Python(Pyodide)에서만 보낼 수 있습니다.") from None

        try:
            response = await asyncio.wait_for(
                pyfetch(
                    request["url"],
                    method=request["method"],
                    headers=request["headers"],
                    body=json.dumps(request["body"], ensure_ascii=False),
                ),
                timeout=REQUEST_TIMEOUT,
            )
        except asyncio.TimeoutError:
            raise ApiError(
                f"요청이 {REQUEST_TIMEOUT}초 안에 끝나지 않았습니다. Base URL 과 네트워크를 확인하세요."
            ) from None
        except Exception as error:
            _trace("error", {"status": 0, "message": f"{type(error).__name__}: {error}"})
            raise ApiError(
                "네트워크 요청이 실패했습니다. 브라우저에서 직접 호출하므로 제공자가 CORS 를 "
                "허용해야 합니다. Base URL 과 HTTPS 주소를 확인하세요. "
                f"({type(error).__name__}: {error})"
            ) from error

        status = response.status
        text = await response.string()
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            _trace("error", {"status": status, "message": "JSON 이 아닌 응답"})
            raise ApiError(
                f"JSON 이 아닌 응답을 받았습니다 (HTTP {status}). Base URL 을 확인하세요."
            ) from None

        if status >= 400 or (isinstance(data, dict) and "error" in data):
            error = data.get("error") if isinstance(data, dict) else None
            message = error.get("message") if isinstance(error, dict) else str(data)[:200]
            _trace("error", {"status": status, "message": message})
            raise ApiError(f"HTTP {status}: {message}")

        choices = data.get("choices") if isinstance(data, dict) else None
        if not choices:
            _trace("error", {"status": status, "message": "choices 없음"})
            raise ApiError("응답에 choices 가 없습니다. OpenAI 호환 chat/completions 응답인지 확인하세요.")

        _trace("response", data)
        if isinstance(data, dict) and data.get("usage"):
            _trace("usage", data["usage"])
        return data


    def first_message(response):
        """choices[0].message 를 꺼냅니다."""
        choices = response.get("choices") or []
        if not choices:
            raise ApiError("응답에 choices 가 없습니다.")
        return choices[0].get("message") or {}


    # ── 수업용 모의 서버 ────────────────────────────────────────────────────────

    def _estimate_tokens(text):
        return max(1, (len(text) + 3) // 4)


    def _usage(body, message):
        prompt = sum(
            _estimate_tokens(json.dumps(item, ensure_ascii=False))
            for item in body.get("messages", [])
        )
        if body.get("tools"):
            prompt += _estimate_tokens(json.dumps(body["tools"], ensure_ascii=False))
        completion = _estimate_tokens(json.dumps(message, ensure_ascii=False))
        return {
            "prompt_tokens": prompt,
            "completion_tokens": completion,
            "total_tokens": prompt + completion,
        }


    def _response(body, message, finish_reason="stop"):
        return {
            "id": "chatcmpl-classroom-mock",
            "object": "chat.completion",
            "model": body.get("model") or MODEL,
            "choices": [{"index": 0, "message": message, "finish_reason": finish_reason}],
            "usage": _usage(body, message),
        }


    def _reject(body):
        """모의 서버가 실제 API 처럼 400 을 돌려줄 조건을 찾습니다."""
        messages = body.get("messages")
        if not isinstance(messages, list) or not messages:
            return "Invalid 'messages': empty array. Expected an array with at least one element."
        for index, message in enumerate(messages):
            if not isinstance(message, dict) or message.get("role") not in (
                "system",
                "user",
                "assistant",
                "tool",
            ):
                return f"Invalid 'messages[{index}].role': expected one of system, user, assistant, tool."
        if not body.get("model"):
            return "you must provide a model parameter"

        fmt = body.get("response_format")
        if fmt is None:
            return None
        if not isinstance(fmt, dict) or fmt.get("type") != "json_schema":
            return "Invalid 'response_format': expected {'type': 'json_schema', ...}."
        spec = fmt.get("json_schema")
        if not isinstance(spec, dict) or not spec.get("name") or not isinstance(spec.get("schema"), dict):
            return "Invalid 'response_format.json_schema': 'name' and 'schema' are required."
        schema = spec["schema"]
        if not spec.get("strict"):
            return None
        if schema.get("additionalProperties") is not False:
            return (
                f"Invalid schema for response_format '{spec['name']}': In context=(root), "
                "'additionalProperties' is required to be supplied and to be false."
            )
        properties = schema.get("properties") or {}
        required = schema.get("required") or []
        missing = [key for key in properties if key not in required]
        if missing:
            return (
                f"Invalid schema for response_format '{spec['name']}': In context=(root), "
                f"'{missing[0]}' is not present in 'required'."
            )
        return None


    COUNT_WORDS = {
        "한": 1, "두": 2, "세": 3, "네": 4, "다섯": 5,
        "여섯": 6, "일곱": 7, "여덟": 8, "아홉": 9, "열": 10,
    }
    _MONEY = re.compile(r"(\d[\d,]*)\s*원")
    _COUNT_WORD = re.compile(r"(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*개")
    _COUNT_DIGIT = re.compile(r"(\d+)\s*개")


    def amounts_in(text):
        """'4,000원' 처럼 적힌 금액을 숫자로 읽습니다."""
        return [int(value.replace(",", "")) for value in _MONEY.findall(text)]


    def counts_in(text):
        """'두 개', '3개' 처럼 적힌 개수를 숫자로 읽습니다."""
        found = [COUNT_WORDS[word] for word in _COUNT_WORD.findall(text)]
        found.extend(int(value) for value in _COUNT_DIGIT.findall(text))
        return found


    def last_user_text(messages):
        """가장 최근 user 메시지의 글자 부분."""
        for message in reversed(messages or []):
            if not isinstance(message, dict) or message.get("role") != "user":
                continue
            content = message.get("content")
            if isinstance(content, str):
                return content
            if isinstance(content, list):
                return " ".join(
                    part.get("text", "")
                    for part in content
                    if isinstance(part, dict) and part.get("type") == "text"
                )
        return ""


    def won(value):
        return f"{value:,}원"


    def mock_answer(question):
        """질문에 적힌 금액과 개수로 답을 계산합니다 (곱셈·덧셈까지만)."""
        numbers = amounts_in(question)
        counts = counts_in(question)
        if not numbers:
            return "이 장의 모의 모델은 금액 계산만 흉내 냅니다. '얼마예요?'처럼 금액이 들어간 질문을 해 주세요."
        if len(numbers) >= 2 and any(word in question for word in ("더", "합", "모두", "전부", "총")):
            return f"{' + '.join(won(number) for number in numbers)} = {won(sum(numbers))}이에요."
        if counts and counts[-1] > 1:
            return f"{won(numbers[0])} × {counts[-1]}개 = {won(numbers[0] * counts[-1])}이에요."
        return f"{won(numbers[0])}으로 계산했어요."


    def fill_schema(schema, values):
        """스키마가 선언한 속성만 골라 채웁니다. 모르는 속성은 null 입니다."""
        properties = schema.get("properties") or {}
        return {key: values.get(key) for key in properties}


    def _mock_content(body):
        text = mock_answer(last_user_text(body.get("messages")))
        fmt = body.get("response_format")
        if isinstance(fmt, dict) and fmt.get("type") == "json_schema":
            schema = (fmt.get("json_schema") or {}).get("schema") or {}
            return json.dumps(fill_schema(schema, {"answer": text}), ensure_ascii=False, separators=(",", ":"))
        return text


    def _mock_complete(request):
        body = request["body"]
        problem = _reject(body)
        if problem:
            _trace("error", {"status": 400, "message": problem})
            raise ApiError(f"HTTP 400: {problem}")

        message = {"role": "assistant", "content": _mock_content(body)}
        response = _response(body, message)
        _trace("response", response)
        _trace("assistant", message)
        _trace("usage", response["usage"])
        return response
  app.py: |
    """1장 — 질문을 보내고 답을 화면에 표시하기.

    샌드위치 값을 묻고, JSON Schema 로 답을 받아 검증한 뒤 출력합니다.
    오른쪽 Chat Completion 패널에서 Request JSON · Response JSON · 단계를 확인하세요.

    미션 2 와 4 는 일부러 오류를 만드는 실습입니다. 표시된 줄을 지웠다가 되돌리면 됩니다.
    """

    import json
    import re

    import openai_client as api

    messages = [
        {"role": "system", "content": api.SYSTEM or "한국어로 초보자도 이해할 수 있게 짧게 답한다."},
        {"role": "user", "content": api.QUESTION},
    ]

    # 응답 형식: answer 하나만 있는 객체. strict 스키마라 모든 속성이 required 이고
    # 추가 속성이 없어야 합니다.
    # 미션 2 — 아래 "additionalProperties": False 줄을 지우고 실행해 보세요.
    answer_schema = {
        "type": "object",
        "properties": {"answer": {"type": "string"}},
        "required": ["answer"],
        "additionalProperties": False,
    }
    answer_format = api.json_schema("chat_answer", answer_schema)

    request = api.build_request(messages, response_format=answer_format)
    print("mode:", api.MODE, "· model:", api.MODEL)
    print("url:", request["url"])
    format_type = (request["body"].get("response_format") or {}).get("type", "-")
    print("messages:", len(messages), "개 · response_format:", format_type)
    api.trace_step("1. 질문 + 앞 대화", detail=f"messages {len(messages)}개")
    api.trace_step("2. messages + JSON Schema", detail=request["url"])

    # 미션 4 — 아래 response_format 인자를 지우면 content 가 JSON 이 아니게 됩니다.
    try:
        response = await api.complete(messages, response_format=answer_format)
    except api.ApiError as error:
        print("[error]", error)
        api.trace_step("3. 응답 받기", ok=False, detail=str(error)[:110])
        response = None

    if response is not None:
        message = api.first_message(response)
        content = message.get("content")
        print("content:", content)
        api.trace_step("3. message.content · 답변 JSON 문자열", detail=str(content)[:90])

        payload = None
        try:
            payload = json.loads(content)
        except (TypeError, json.JSONDecodeError) as error:
            print("[parse] 실패:", error)
            api.trace_step("4. 파싱하고 answer 검증", ok=False, detail="JSON 이 아닌 content")

        if isinstance(payload, dict):
            answer = payload.get("answer")
            if isinstance(answer, str) and answer.strip():
                answer = answer.strip()
                numbers = re.findall(r"\d[\d,]*", answer)
                value = int(numbers[-1].replace(",", "")) if numbers else 0
                print("answer:", answer)
                print("answer number:", value)
                api.trace_step("4. 파싱하고 answer 검증", ok=True, detail="answer 는 비어 있지 않은 문자열")
                api.trace_step("5. result.answer · 화면에 답 표시", detail=answer)
            else:
                print("[validate] 실패: answer 가 비어 있지 않은 문자열이 아닙니다.")
                api.trace_step("4. 파싱하고 answer 검증", ok=False, detail="answer 없음")
missions:
  - id: chat-run
    title:
      ko: 첫 요청과 답 표시
      en: First request and answer
    goal: |
      app.py 를 그대로 실행하고, 오른쪽 Chat Completion 패널에서 Request JSON · Response JSON · 단계 탭을 확인하세요.
    hint: |
      실행 버튼을 누르면 mode: mock, url: mock://classroom/chat/completions, messages: 2 개 가 나옵니다. 이어서 content 에 {"answer":"…"} 모양의 JSON 문자열이, 그 아래 answer: 와 answer number: 가 출력되면 성공입니다. Response JSON 탭에서는 choices[0].message.content 가 JSON 문자열인 것을, 단계 탭에서는 처리 순서 1~5 를 볼 수 있습니다.
    check:
      - type: stdout-contains
        value: 'answer:'
      - type: stdout-contains
        value: 'response_format: json_schema'
      - type: file-matches
        value: 'json_schema\('
  - id: chat-schema-400
    title:
      ko: 스키마가 틀리면 400
      en: A broken schema is a 400
    goal: |
      app.py 의 answer_schema 에서 "additionalProperties": False 줄을 지우고 실행해, 모의 서버가 실제 API 처럼 400 을 돌려주는지 확인하세요.
    hint: |
      strict 스키마는 모든 속성이 required 이고 additionalProperties 가 false 여야 합니다. 줄을 지우고 실행하면 [error] HTTP 400: Invalid schema for response_format 'chat_answer': … 가 출력됩니다. 확인한 뒤 그 줄을 되돌려 놓으세요. 다음 미션은 정상 스키마에서 실행해야 합니다.
    check:
      - type: stdout-contains
        value: 'HTTP 400'
      - type: stdout-contains
        value: 'response_format'
  - id: chat-count
    title:
      ko: 질문을 바꾸면 답도 바뀐다
      en: Change the question, change the answer
    goal: |
      코드는 그대로 두고 오른쪽 패널의 User Prompt 를 샌드위치 한 개가 4,000원이야. 세 개면 얼마야? 로 바꾸고 다시 실행하세요.
    hint: |
      모의 모델은 질문에 적힌 금액과 개수를 읽어 계산합니다. 두 개면 8,000원, 세 개면 12,000원이 나옵니다. answer number: 12000 이 출력되면 확인된 것입니다. Live Mode 에서는 실제 모델이 계산하므로 숫자 표기가 조금 달라도 answer number 는 같은 값이 나옵니다.
    check:
      - type: stdout-contains
        value: 'answer number: 12000'
  - id: chat-parse
    title:
      ko: JSON 이 아닌 답은 거부한다
      en: Reject an answer that is not JSON
    goal: |
      api.complete(...) 호출에서 response_format=answer_format 인자를 지우고 실행해, JSON 파싱이 실패하는 것을 확인하세요.
    hint: |
      response_format 이 없으면 모델은 JSON 대신 보통 문장을 돌려줍니다. 앱이 json.loads 로 파싱하다 실패하고 [parse] 실패: … 를 출력합니다. 화면에 답을 그리기 전에 파싱과 검증을 거쳐야 하는 이유가 여기에 있습니다. 확인한 뒤 인자를 되돌려 놓으세요.
    check:
      - type: stdout-contains
        value: '[parse] 실패'
---
## 이 장에서 만드는 것

ChatGPT 같은 앱의 가장 작은 뼈대는 **chat completion 호출 한 번**입니다. 질문을 `messages` 에 담아 보내고, 돌아온 JSON 에서 답을 꺼내 검증한 뒤 화면에 그립니다. 이 장에서는 그 다섯 단계를 코드로 직접 따라갑니다.

- 모델에게 **JSON Schema** 로 답의 모양을 지정합니다(`response_format`).
- 응답은 `choices[0].message.content` 라는 **문자열**로 옵니다. 그 안이 JSON 입니다.
- 파싱과 검증을 통과한 값만 화면에 씁니다.

> 이 강의의 Python 은 브라우저 안의 진짜 CPython(Pyodide)에서 실행됩니다. 코드와 사진은 서버로 보내지 않습니다.

## 처리 순서

| 단계 | 하는 일 | 어디서 |
| --- | --- | --- |
| 1 | 질문 + 앞 대화를 모읍니다 | 앱 |
| 2 | `messages` 와 JSON Schema 를 만들어 보냅니다 | 앱 → 모델 |
| 3 | `message.content`(답변 JSON 문자열)를 받습니다 | 모델 → 앱 |
| 4 | 파싱하고 `answer` 를 검증합니다 | 앱 |
| 5 | `result.answer` 를 화면에 표시합니다 | 앱 |

오른쪽 **Chat Completion** 패널의 `단계` 탭에서 이 실행의 1~5 단계가 체크 표시와 함께 보입니다.

## 1. 요청 만들기

요청 본문은 세 가지만 기억하면 됩니다.

```json
{
  "model": "gpt-4.1-mini",
  "messages": [
    {"role": "system", "content": "한국어로 초보자도 이해할 수 있게 짧게 답한다."},
    {"role": "user", "content": "샌드위치 한 개가 4,000원이야. 두 개면 얼마야?"}
  ],
  "response_format": {
    "type": "json_schema",
    "json_schema": {
      "name": "chat_answer",
      "strict": true,
      "schema": {
        "type": "object",
        "properties": {"answer": {"type": "string"}},
        "required": ["answer"],
        "additionalProperties": false
      }
    }
  }
}
```

`strict` 스키마에는 규칙이 있습니다.

- `properties` 의 모든 속성이 `required` 에 있어야 합니다.
- `additionalProperties` 는 반드시 `false` 입니다.

이 규칙을 어기면 실제 API 도 모의 서버도 **HTTP 400** 으로 거절합니다. `app.py` 의 스키마가 그대로 들어 있는 이유입니다.

### Mission 1 — 첫 요청과 답 표시

- **개념** 요청을 만들고, 응답에서 답을 꺼내 검증한 뒤 출력합니다.
- **실습** 실행 버튼을 누르고 `mode: mock`, `content: {"answer":"…"}`, `answer:`, `answer number:` 를 차례로 확인하세요.
- **완료 조건** `answer:` 와 `response_format: json_schema` 가 출력되면 완료입니다.

## 2. 응답 읽기

응답에서 꼭 읽는 값은 다음과 같습니다.

| 위치 | 값 | 의미 |
| --- | --- | --- |
| `choices[0].message.role` | `assistant` | 답을 만든 주체 |
| `choices[0].message.content` | 문자열 | **JSON 이 담긴 문자열** |
| `choices[0].finish_reason` | `stop` / `length` / `tool_calls` | 끝난 이유 |
| `usage.total_tokens` | 숫자 | 쓴 토큰 합계 |

`content` 가 문자열이라는 점이 헷갈리기 쉽습니다. 화면에 그대로 그리면 `{"answer":…}` 가 보입니다. `json.loads(content)` 로 꺼내야 비로소 `answer` 를 쓸 수 있습니다.

```python
message = api.first_message(response)
content = message["content"]          # '{"answer":"4,000원 × 2개 = 8,000원이에요."}'
payload = json.loads(content)          # {"answer": "4,000원 × 2개 = 8,000원이에요."}
answer = payload["answer"]             # 4,000원 × 2개 = 8,000원이에요.
```

### Mission 2 — 스키마가 틀리면 400

- **개념** strict 스키마 규칙을 어기면 요청 자체가 거절됩니다.
- **실습** `answer_schema` 에서 `"additionalProperties": False` 줄을 지우고 실행하세요. `[error] HTTP 400: Invalid schema for response_format 'chat_answer': …` 가 출력됩니다.
- **완료 조건** `HTTP 400` 과 `response_format` 이 출력되면 완료입니다. 확인한 뒤 줄을 되돌려 놓으세요.

## 3. 검증하고 그리기

모델의 답을 그대로 화면에 쓰지 않는 이유는 두 가지입니다.

1. **형식** — JSON 이 아닐 수도 있습니다(`finish_reason` 이 `length` 면 잘립니다).
2. **내용** — 형식이 맞아도 값이 비어 있을 수 있습니다.

그래서 `app.py` 는 `json.loads` 를 `try` 로 감싸고, `answer` 가 비어 있지 않은 문자열인지 확인한 뒤에만 출력합니다. 화면에 그릴 때는 HTML 로 해석하지 말고 텍스트로 넣습니다(`textContent`).

### Mission 3 — 질문을 바꾸면 답도 바뀐다

- **개념** 모델에게 가는 것은 코드가 아니라 `messages` 입니다.
- **실습** 오른쪽 패널의 **User Prompt** 를 `샌드위치 한 개가 4,000원이야. 세 개면 얼마야?` 로 바꾸고 다시 실행하세요.
- **완료 조건** `answer number: 12000` 이 출력되면 완료입니다.

### Mission 4 — JSON 이 아닌 답은 거부한다

- **개념** `response_format` 이 없으면 모델은 보통 문장을 돌려줍니다.
- **실습** `api.complete(...)` 에서 `response_format=answer_format` 인자를 지우고 실행하세요.
- **완료 조건** `[parse] 실패` 가 출력되면 완료입니다. 확인한 뒤 인자를 되돌려 놓으세요.

## Mock Mode 가 답을 만드는 방법

Mock Mode 는 정해진 문장 하나를 돌려주는 것이 아닙니다. 보낸 요청을 읽고 답을 만듭니다.

| 요청에서 보는 것 | 하는 일 |
| --- | --- |
| `messages` 의 마지막 `user` 글 | 금액(`4,000원`)과 개수(`두 개`)를 읽어 곱하거나 더합니다 |
| `response_format.schema` | 선언된 속성만 골라 JSON 문자열로 답합니다 |
| `strict` 규칙 위반 | 실제 API 와 같은 문구로 **400** 을 돌려줍니다 |
| `model`, `messages` 누락 | 실제 API 와 같은 문구로 **400** 을 돌려줍니다 |

그래서 질문을 `세 개` 로 바꾸면 12,000원이 되고, 스키마를 깨면 400 이 납니다. 다만 모의 모델이 하는 계산은 곱셈·덧셈까지입니다. 그 밖의 질문에는 그렇다고 답합니다.

## Live Mode 로 실제 모델에 연결하기

1. 오른쪽 패널에서 **Live Mode** 를 누릅니다.
2. Base URL(예: `https://api.openai.com/v1`), Model ID, API Key 를 입력합니다.
3. 실행합니다. 같은 `app.py` 가 실제 `POST /chat/completions` 를 보냅니다.

| | Mock Mode | Live Mode |
| --- | --- | --- |
| 네트워크 | 쓰지 않음 | 브라우저에서 직접 요청 |
| API Key | 필요 없음 | 제공자에 따라 필요 |
| 요금 | 없음 | 제공자 정책에 따름 |
| 응답 | 요청을 읽어 만든 모의 답 | 실제 모델의 답 |

**API Key 는 어디에도 남지 않습니다.** 패널에 넣은 값은 실행할 때 환경 변수로만 전달되고, 실행이 끝나면 지워집니다. 소스코드·저장 세션·요청 기록에 남지 않으며 Request JSON 의 `Authorization` 헤더는 가려집니다. 실제 서비스에서는 키를 브라우저가 아니라 서버에 두세요.

## 막혔을 때

- `[error] HTTP 400` — 스키마 규칙(`required`, `additionalProperties: false`)을 확인하세요.
- `[parse] 실패` — `response_format` 이 빠졌는지, `finish_reason` 이 `length` 인지 보세요.
- `Live Mode 에는 Base URL 이 필요합니다` — 패널의 Base URL 을 채우세요.
- Live Mode 에서 `Failed to fetch` — 제공자가 브라우저 직접 호출(CORS)을 허용해야 합니다.
- 모의 답이 단순해 보여도 정상입니다. 이 장의 모의 모델은 금액 계산만 흉내 냅니다.

## 다음 장

사진 한 장을 함께 보내면 모델이 훨씬 많은 것을 읽습니다. 2장에서 `content` 배열에 글과 사진을 나란히 넣어 봅니다.
