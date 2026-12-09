---
id: llm-app-tools
order: 7
track: { ko: LLM App, en: LLM App }
title:
  ko: LLM App 4 · Tool Calling
  en: LLM App 4 · Tool Calling
subtitle:
  ko: 모델의 tool_calls 를 앱이 실행하고, 같은 호출 ID 로 결과를 돌려줍니다
  en: Run the model’s tool_calls in the app and answer with the same call id
level:
  ko: 중급
  en: Intermediate
runtime: python
runTimeout: 90
panels: [completion, output]
entry: app.py
completion:
  mode: mock
  baseUrl: ''
  model: gpt-4.1-mini
  system: 금액 계산이 필요하면 도구를 사용한다.
  user: 7,200원과 4,800원을 더해 줘.
files:
  openai_client.py: |
    """수업용 OpenAI 호환 클라이언트 — 4장 Tool Calling.

    같은 함수가 두 가지로 동작합니다.

    * Mock Mode — 네트워크를 쓰지 않습니다. 요청에 도구 정의가 있으면 질문 속 금액을
      arguments 로 담아 tool_calls 를 돌려주고, 돌려받은 tool 메시지의 값을 그대로
      읽어 최종 답을 만드는 수업용 모의 모델입니다. 호출 ID 가 어긋나면 실제 API 처럼
      HTTP 400 오류를 돌려줍니다.
    * Live Mode — 오른쪽 Chat Completion 패널의 Base URL 로 진짜
      POST /chat/completions 를 보냅니다. response_format·tools·image_url 도 그대로
      전달되므로, 키만 넣으면 이 장의 코드가 실제 모델에서도 돌아갑니다.

    Base URL·API Key·Model ID·프롬프트는 패널에서 실행할 때 환경 변수로 들어옵니다.
    키는 이 파일에도, 저장 세션에도 남지 않습니다.
    """

    import hashlib
    import json
    import os
    import re

    MODE = (os.environ.get("LLM_MODE") or "mock").strip().lower()
    BASE_URL = (os.environ.get("LLM_BASE_URL") or "").strip()
    API_KEY = os.environ.get("LLM_API_KEY") or ""
    MODEL = (os.environ.get("LLM_MODEL") or "").strip()
    SYSTEM = os.environ.get("LLM_SYSTEM") or ""
    QUESTION = os.environ.get("LLM_USER") or "7,200원과 4,800원을 더해 줘."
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
        tools=None,
        tool_choice=None,
        parallel_tool_calls=None,
        temperature=None,
        max_tokens=None,
    ):
        """HTTP 요청의 주소·헤더·본문을 dict 로 만듭니다."""
        body = {"model": MODEL, "messages": messages}
        if response_format is not None:
            body["response_format"] = response_format
        if tools is not None:
            body["tools"] = tools
        if tool_choice is not None:
            body["tool_choice"] = tool_choice
        if parallel_tool_calls is not None:
            body["parallel_tool_calls"] = parallel_tool_calls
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

        tools = body.get("tools")
        if tools is not None and not isinstance(tools, list):
            return "Invalid 'tools': expected an array of function definitions."

        # tool 메시지는 반드시 바로 앞 assistant 의 tool_calls 에 대한 답이어야 합니다.
        pending_ids = []
        for index, message in enumerate(messages):
            if message.get("role") == "assistant" and message.get("tool_calls"):
                pending_ids = [
                    call.get("id") for call in message["tool_calls"] if isinstance(call, dict)
                ]
            elif message.get("role") == "tool" and message.get("tool_call_id") not in pending_ids:
                return (
                    "Invalid parameter: messages with role 'tool' must be a response to a "
                    "preceding message with 'tool_calls'."
                )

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


    def tool_names(body):
        names = set()
        for tool in body.get("tools") or []:
            if isinstance(tool, dict) and tool.get("type") == "function":
                name = (tool.get("function") or {}).get("name")
                if isinstance(name, str):
                    names.add(name)
        return names


    def pending_call(messages):
        """아직 tool 메시지로 답하지 않은 assistant 의 tool_calls."""
        for message in reversed(messages or []):
            if message.get("role") == "tool":
                continue
            if message.get("role") == "assistant" and message.get("tool_calls"):
                return message["tool_calls"][0]
            return None
        return None


    def _structured(body, values):
        fmt = body.get("response_format")
        if isinstance(fmt, dict) and fmt.get("type") == "json_schema":
            schema = (fmt.get("json_schema") or {}).get("schema") or {}
            return json.dumps(fill_schema(schema, values), ensure_ascii=False, separators=(",", ":"))
        return json.dumps(values, ensure_ascii=False, separators=(",", ":"))


    def _mock_message(body):
        messages = body.get("messages") or []
        last = messages[-1] if messages else {}

        if last.get("role") == "tool":
            try:
                value = json.loads(last.get("content") or "{}")
            except json.JSONDecodeError:
                value = {}
            total = value.get("total") if isinstance(value, dict) else None
            answer = f"합계는 {won(total)}이에요." if isinstance(total, int) else "도구 결과에서 합계를 읽지 못했어요."
            return {
                "role": "assistant",
                "content": _structured(body, {"answer": answer, "total": total}),
            }, "stop"

        amounts = amounts_in(last_user_text(messages))
        if "sum_amounts" in tool_names(body) and amounts:
            arguments = json.dumps({"amounts": amounts}, ensure_ascii=False, separators=(",", ":"))
            call_id = "call_lab_" + hashlib.sha1(arguments.encode("utf-8")).hexdigest()[:8]
            return {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": call_id,
                        "type": "function",
                        "function": {"name": "sum_amounts", "arguments": arguments},
                    }
                ],
            }, "tool_calls"

        total = sum(amounts) if amounts else None
        answer = (
            f"합계는 {won(total)}이에요." if total is not None else "더할 금액을 찾지 못했어요."
        )
        return {"role": "assistant", "content": _structured(body, {"answer": answer, "total": total})}, "stop"


    def _mock_complete(request):
        body = request["body"]
        problem = _reject(body)
        if problem:
            _trace("error", {"status": 400, "message": problem})
            raise ApiError(f"HTTP 400: {problem}")

        message, finish_reason = _mock_message(body)
        response = _response(body, message, finish_reason)
        _trace("response", response)
        _trace("assistant", message)
        _trace("usage", response["usage"])
        return response
  app.py: |
    """4장 — 모델의 도구 요청을 실행하고 결과를 돌려주기.

    1) 질문과 sum_amounts 도구 정의를 보냅니다.
    2) 모델이 함수 이름과 더할 값을 tool_calls 로 요청합니다.
    3) 앱이 실제로 더하고, 같은 호출 ID 로 role: "tool" 메시지를 붙입니다.
    4) 두 번째 호출에서 모델이 그 결과로 정해진 JSON 답을 만듭니다.

    미션 4·5 는 일부러 오류와 불일치를 만드는 실습입니다.
    """

    import json

    import openai_client as api

    question = api.QUESTION or "7,200원과 4,800원을 더해 줘."
    messages = [
        {"role": "system", "content": api.SYSTEM or "금액 계산이 필요하면 도구를 사용한다."},
        {"role": "user", "content": question},
    ]

    sum_tool = {
        "type": "function",
        "function": {
            "name": "sum_amounts",
            "description": "금액 목록을 더해 총액을 돌려준다.",
            "strict": True,
            "parameters": {
                "type": "object",
                "properties": {"amounts": {"type": "array", "items": {"type": "integer"}}},
                "required": ["amounts"],
                "additionalProperties": False,
            },
        },
    }

    sum_format = api.json_schema("sum_answer", {
        "type": "object",
        "properties": {"answer": {"type": "string"}, "total": {"type": "integer"}},
        "required": ["answer", "total"],
        "additionalProperties": False,
    })

    api.trace_step("1. 질문", detail=question)
    api.trace_step("2. 질문 + sum_amounts 도구 정의", detail="tools=1 · tool_choice=sum_amounts")

    try:
        first = await api.complete(
            messages,
            tools=[sum_tool],
            tool_choice={"type": "function", "function": {"name": "sum_amounts"}},
            parallel_tool_calls=False,
        )
    except api.ApiError as error:
        print("[error]", error)
        api.trace_step("3. tool_calls 받기", ok=False, detail=str(error)[:110])
        first = None

    if first is not None:
        message = api.first_message(first)
        calls = message.get("tool_calls") or []
        print("[tool] calls:", len(calls))

        if not calls:
            print("[tool] 도구 요청이 없습니다. 응답:", message.get("content"))
            api.trace_step("3. tool_calls · 호출 ID와 arguments", ok=False, detail="tool_calls 없음")
        else:
            call = calls[0]
            print("[tool] name:", call["function"]["name"], "· id:", call["id"])
            print("[tool] arguments:", call["function"]["arguments"])
            api.trace_step("3. tool_calls · 호출 ID와 arguments", detail=f"{call['id']} {call['function']['arguments']}")

            arguments = json.loads(call["function"]["arguments"])
            # 계산은 모델이 아니라 앱(서버)이 합니다.
            total = sum(arguments["amounts"])
            print("[tool] total:", total)
            api.trace_step("4. 입력 확인 → 앱이 계산", detail=f"{arguments['amounts']} → {total}")

            # 미션 4 — 아래 tool_call_id 를 다른 값(예: "call_lab_other")으로 바꿔 실행해 보세요.
            # 미션 5 — 아래 content 를 json.dumps({"total": 11000}) 으로 바꿔 실행해 보세요.
            tool_message = {
                "role": "tool",
                "tool_call_id": call["id"],
                "content": json.dumps({"total": total}),
            }
            next_messages = messages + [message, tool_message]
            api.trace_step("5. assistant 호출 + 같은 ID의 tool 결과", detail=tool_message["tool_call_id"])

            try:
                second = await api.complete(next_messages, response_format=sum_format)
            except api.ApiError as error:
                print("[error]", error)
                api.trace_step("6. 스키마에 맞춘 answer + total", ok=False, detail=str(error)[:110])
                second = None

            if second is not None:
                payload = json.loads(api.first_message(second).get("content") or "{}")
                print("answer:", payload.get("answer"))
                print("total:", payload.get("total"))
                verdict = payload.get("total") == total
                print("VERDICT:", "PASS" if verdict else "FAIL")
                api.trace_step("6. 스키마에 맞춘 answer + total", detail=str(payload)[:90])
                api.trace_step("7. 계산값 일치 확인 → 답 표시", ok=verdict,
                               detail=f"모델 {payload.get('total')} vs 앱 {total}")
missions:
  - id: tool-request
    title:
      ko: 도구 요청 받기
      en: Receive the tool request
    goal: |
      app.py 를 실행해 모델이 sum_amounts 도구를 어떤 이름과 인자로 요청하는지 확인하세요.
    hint: |
      [tool] calls: 1, [tool] name: sum_amounts · id: call_lab_…, [tool] arguments: {"amounts":[7200,4800]} 이 출력되면 성공입니다. 모델이 스스로 더한 것이 아니라, 앱에게 더해 달라고 요청한 것입니다. Response JSON 에서 content 가 null 이고 finish_reason 이 tool_calls 인지 확인해 보세요.
    check:
      - type: stdout-contains
        value: '[tool] name: sum_amounts'
      - type: file-matches
        value: 'tools=\[sum_tool\]'
  - id: tool-execute
    title:
      ko: 앱이 실제로 계산하기
      en: The app does the sum
    goal: |
      tool 인자를 확인한 뒤 앱이 더한 값을 출력하는지 보세요.
    hint: |
      [tool] total: 12000 이 출력되면 성공입니다. 도구 실행은 앱(서버)의 몫입니다. 확인 없이 모델이 준 값을 그대로 믿으면 안 되므로, 앱이 인자를 검사하고 직접 계산합니다.
    check:
      - type: stdout-contains
        value: '[tool] total: 12000'
  - id: tool-answer
    title:
      ko: 두 번째 호출로 답 받기
      en: Answer with the second call
    goal: |
      tool 메시지를 붙인 두 번째 호출이 스키마에 맞는 answer 와 total 을 돌려주는지 확인하세요.
    hint: |
      answer: 합계는 12,000원이에요. total: 12000 VERDICT: PASS 가 출력되면 성공입니다. 두 번째 messages 는 system · user · assistant(tool_calls) · tool 순서여야 하고, tool 메시지의 tool_call_id 는 첫 응답의 id 와 같아야 합니다.
    check:
      - type: stdout-contains
        value: 'answer:'
      - type: stdout-contains
        value: 'VERDICT: PASS'
  - id: tool-bad-id
    title:
      ko: 호출 ID 가 다르면 400
      en: A different call id is a 400
    goal: |
      tool_message 의 tool_call_id 를 다른 값(예: "call_lab_other")으로 바꿔 실행하고, 오류를 확인하세요.
    hint: |
      [error] HTTP 400: Invalid parameter: messages with role 'tool' must be a response to a preceding message with 'tool_calls'. 가 출력됩니다. 도구 결과는 반드시 그 요청에 대한 답이어야 합니다. 확인한 뒤 원래대로 되돌려 놓으세요.
    check:
      - type: stdout-contains
        value: "role 'tool'"
  - id: tool-tamper
    title:
      ko: 결과를 조작하면 드러난다
      en: A tampered result shows up
    goal: |
      tool 메시지의 content 를 {"total": 11000} 으로 바꿔 실행해, 모델 답과 앱 계산이 어긋나는 것을 확인하세요.
    hint: |
      모델은 돌려받은 11,000원을 그대로 답합니다. 앱은 자기 계산값 12,000원과 비교하므로 VERDICT: FAIL 이 출력됩니다. 모델의 답을 검증 없이 화면에 그대로 쓰면 안 되는 이유입니다. 확인한 뒤 원래대로 되돌려 놓으세요.
    check:
      - type: stdout-contains
        value: 'VERDICT: FAIL'
---
## 이 장에서 만드는 것

3장까지는 앱이 모든 순서를 정했습니다. 이번에는 모델이 **"이 함수를 이 값으로 실행해 달라"** 고 요청합니다. 앱은 그 요청을 확인하고 실제로 실행한 뒤, 결과를 같은 호출 ID 로 돌려줍니다. 그리고 두 번째 호출에서 모델이 그 결과로 답합니다.

- 요청에 `tools` 를 넣습니다(함수 이름·설명·인자 스키마).
- 응답의 `choices[0].message.tool_calls` 에 호출 ID와 인자가 옵니다.
- 앱이 실행하고 `{"role": "tool", "tool_call_id": …, "content": …}` 를 **assistant 메시지 뒤에** 붙입니다.
- 두 번째 호출에서 정해진 JSON 답을 받습니다.

## 처리 순서

| 단계 | 하는 일 | 어디서 |
| --- | --- | --- |
| 1 | "7,200원과 4,800원을 더해 줘" | 사용자 |
| 2 | 질문 + `sum_amounts` 도구 정의를 보냅니다 | 앱 → 모델 |
| 3 | `tool_calls` · 호출 ID와 `arguments` 를 받습니다 | 모델 → 앱 |
| 4 | 인자를 확인하고 앱이 계산합니다 | 앱 |
| 5 | assistant 메시지 + 같은 ID의 `tool` 메시지를 붙여 다시 호출 | 앱 → 모델 |
| 6 | 스키마에 맞춘 `answer` + `total` 을 받습니다 | 모델 → 앱 |
| 7 | 계산값과 일치하는지 확인하고 답을 표시합니다 | 앱 |

## 1. 도구 정의

```json
{
  "type": "function",
  "function": {
    "name": "sum_amounts",
    "description": "금액 목록을 더해 총액을 돌려준다.",
    "strict": true,
    "parameters": {
      "type": "object",
      "properties": {"amounts": {"type": "array", "items": {"type": "integer"}}},
      "required": ["amounts"],
      "additionalProperties": false
    }
  }
}
```

`parameters` 도 strict 스키마입니다. `description` 은 모델이 언제 이 도구를 쓸지 판단하는 근거이므로 짧고 분명하게 씁니다.

### Mission 1 — 도구 요청 받기

- **개념** 모델은 계산을 대신하지 않고, 앱에게 계산을 요청합니다.
- **실습** 실행하고 `[tool] name: sum_amounts`, `[tool] arguments` 를 확인하세요. Response JSON 의 `content` 가 `null` 이고 `finish_reason` 이 `tool_calls` 인지도 보세요.
- **완료 조건** `[tool] name: sum_amounts` 가 출력되면 완료입니다.

## 2. tool_calls 읽기

첫 응답의 `message` 는 이렇게 생겼습니다.

```json
{
  "role": "assistant",
  "content": null,
  "tool_calls": [
    {
      "id": "call_lab_f1540afa",
      "type": "function",
      "function": {"name": "sum_amounts", "arguments": "{\"amounts\":[7200,4800]}"}
    }
  ]
}
```

`arguments` 는 **문자열**입니다. `json.loads` 로 꺼내야 합니다. 그리고 이 값은 모델이 만든 것이므로 그대로 믿지 말고 검사합니다.

```python
arguments = json.loads(call["function"]["arguments"])
total = sum(arguments["amounts"])          # 계산은 앱이 합니다
```

### Mission 2 — 앱이 실제로 계산하기

- **개념** 도구 실행은 앱(서버)의 몫입니다.
- **실습** `[tool] total:` 값을 확인하세요.
- **완료 조건** `[tool] total: 12000` 이 출력되면 완료입니다.

## 3. 두 번째 호출

tool 메시지는 **assistant 의 tool_calls 바로 뒤에** 와야 하고, `tool_call_id` 가 그 호출의 `id` 와 같아야 합니다.

```python
tool_message = {
    "role": "tool",
    "tool_call_id": call["id"],
    "content": json.dumps({"total": total}),
}
next_messages = messages + [message, tool_message]
second = await api.complete(next_messages, response_format=sum_format)
```

`messages` 에는 첫 assistant 메시지(`content: null`, `tool_calls`)도 그대로 넣어야 합니다. 대화 전체를 매번 다시 보내는 원칙은 1장과 같습니다.

### Mission 3 — 두 번째 호출로 답 받기

- **개념** 모델은 도구 결과를 읽어 정해진 JSON 으로 답합니다.
- **실습** `answer:`, `total:`, `VERDICT:` 를 확인하세요.
- **완료 조건** `answer:` 와 `VERDICT: PASS` 가 출력되면 완료입니다.

### Mission 4 — 호출 ID 가 다르면 400

- **개념** tool 메시지는 반드시 그 요청에 대한 답이어야 합니다.
- **실습** `tool_message` 의 `tool_call_id` 를 `"call_lab_other"` 로 바꾸고 실행하세요.
- **완료 조건** `role 'tool'` 이 들어간 400 오류가 출력되면 완료입니다. 확인한 뒤 되돌려 놓으세요.

## 4. 결과를 검증하기

모델이 도구 결과를 그대로 반영했다고 가정하지 않습니다. 앱은 자기 계산값과 모델의 `total` 을 비교합니다.

| 값 | 어디서 | 뜻 |
| --- | --- | --- |
| `total` (앱) | `sum(arguments["amounts"])` | 앱이 계산한 값 |
| `payload["total"]` | 모델의 답 | 모델이 답에 적은 값 |
| `VERDICT` | 비교 결과 | 두 값이 같으면 PASS |

### Mission 5 — 결과를 조작하면 드러난다

- **개념** 도구 결과를 신뢰하면 모델의 답도 같이 틀어집니다. 그래서 대조가 필요합니다.
- **실습** `tool_message["content"]` 를 `json.dumps({"total": 11000})` 으로 바꾸고 실행하세요.
- **완료 조건** `VERDICT: FAIL` 이 출력되면 완료입니다. 확인한 뒤 되돌려 놓으세요.

## Mock Mode 는 도구를 어떻게 흉내 내는가

| 요청에서 보는 것 | 하는 일 |
| --- | --- |
| `tools` 에 `sum_amounts` 가 있는가 | 질문 속 금액을 `arguments` 로 담아 `tool_calls` 를 돌려줍니다 |
| 도구 정의가 없으면 | 도구 없이 스스로 계산한 답을 돌려줍니다 |
| 마지막 메시지가 `tool` 이면 | 그 내용의 `total` 을 그대로 최종 답에 씁니다 |
| `tool_call_id` 가 어긋나면 | 실제 API 와 같은 문구로 **400** |
| 질문에 금액이 없으면 | 더할 값이 없다고 답합니다 |

호출 ID 는 인자에서 만들어지므로 같은 질문에는 같은 ID 가 나옵니다. 모의 모델이 값을 만들지 않고 **요청을 읽어** 답한다는 점을 확인해 보세요.

## Live Mode

패널에서 **Live Mode** 로 바꾸고 Base URL · Model ID · API Key 를 넣으면 실제 모델이 진짜로 도구를 요청합니다. 첫 호출의 `tools` · `tool_choice` · `parallel_tool_calls` 가 그대로 전달되고, 두 번째 호출의 `messages` 구성도 같습니다.

모델이 도구를 부르지 않고 스스로 계산해 버릴 수도 있습니다. 그때는 `[tool] 도구 요청이 없습니다` 가 출력됩니다. 실제 API 에서도 흔한 일이므로 앱이 두 경우를 모두 처리해야 합니다.

## 막혔을 때

- `[tool] calls: 0` — 질문에 금액이 있는지, `tools` 를 보냈는지 확인하세요.
- `role 'tool'` 400 — `tool_call_id` 와 assistant 메시지를 넣는 순서를 확인하세요.
- `KeyError: 'tool_calls'` — 도구를 요청하지 않은 응답입니다. `.get("tool_calls") or []` 로 받으세요.
- `VERDICT: FAIL` — 모델 답의 `total` 과 앱 계산값이 다릅니다. tool 메시지 내용을 확인하세요.
- `finish_reason` 이 `length` 면 답이 잘렸습니다.

## 다음 장

이제 재료가 모두 모였습니다. 5장에서 사진 판독 · 도구 호출 · 고정 JSON 응답을 하나의 흐름으로 묶고, 앱이 마지막에 다시 대조합니다.
