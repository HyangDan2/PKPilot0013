/**
 * The LLM App track, run for real.
 *
 * The five lessons ship Python that the browser runs in Pyodide; here the same
 * files run through the local interpreter, so a mock that stopped reading its
 * request — or a mission that no longer fires on the output it describes — fails
 * the suite instead of the class.
 *
 * Every lesson is exercised three ways:
 *  1. its shipped files, in Mock Mode, with the trace file the panel reads;
 *  2. the deliberate break each later mission asks for (400s, tampering, …);
 *  3. the mission checks themselves, evaluated against the run they describe.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LESSONS, lessonById } from '../src/lessons';
import { evaluateCheck } from '../src/lessons/checks';
import type { Lesson, LessonState } from '../src/lessons/types';

const hasPython = (() => {
  try {
    execFileSync('python3', ['-c', 'print(1)'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

const RUNNER = [
  'import ast, asyncio',
  "src = open('app.py', encoding='utf-8').read()",
  "code = compile(src, 'app.py', 'exec', flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)",
  "asyncio.run(eval(code, {'__name__': '__main__'}))",
].join('\n');

interface Variant {
  /** Edits applied to the lesson's starting files (path → [find, replace][]). */
  edits?: { path: string; find: string; replace: string }[];
  env?: Record<string, string>;
}

interface RunResult {
  stdout: string;
  stderr: string;
  trace: { kind: string; data: Record<string, unknown> }[];
  files: Record<string, string>;
}

const runLesson = (lesson: Lesson, variant: Variant = {}): RunResult => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-llm-'));
  const files = { ...lesson.files };
  for (const edit of variant.edits ?? []) {
    const before = files[edit.path];
    expect(before, `${edit.path} must exist in ${lesson.id}`).toBeTruthy();
    const after = before.split(edit.find).join(edit.replace);
    expect(after, `edit for ${lesson.id} must change ${edit.path}`).not.toBe(before);
    files[edit.path] = after;
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  writeFileSync(join(dir, 'runner.py'), RUNNER);
  const tracePath = join(dir, 'trace.jsonl');
  const stdout = execFileSync('python3', ['runner.py'], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      LLM_MODE: 'mock',
      LLM_MODEL: 'gpt-4.1-mini',
      LLM_BASE_URL: '',
      LLM_API_KEY: '',
      LLM_SYSTEM: '',
      LLM_USER: '',
      CP_TRACE_PATH: tracePath,
      ...variant.env,
    },
    timeout: 60_000,
  });
  let trace: RunResult['trace'] = [];
  try {
    trace = readFileSync(tracePath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  } catch {
    trace = [];
  }
  return { stdout, stderr: '', trace, files };
};

const stateFor = (files: Record<string, string>, stdout: string): LessonState => ({
  runtime: 'python',
  files,
  active: 'app.py',
  runs: 1,
  stdout,
  stderr: '',
  history: [],
  lastCommand: 'python app.py',
  gitInitialized: false,
  gitTotalCommits: 0,
  gitMergeCommits: 0,
  gitBranch: null,
  gitBranches: [],
  gitMainTip: null,
  gitRemotes: [],
  gitRemoteBranches: [],
  gitFastForwards: 0,
});

const TRACK_IDS = [
  'llm-app-chat',
  'llm-app-image',
  'llm-app-orchestration',
  'llm-app-tools',
  'llm-app-receipt',
];

const lesson = (id: string): Lesson => {
  const found = lessonById(id);
  if (!found) throw new Error(`missing lesson ${id}`);
  return found;
};

describe('the LLM App track in the catalog', () => {
  it('sits after the existing lessons and carries the track label', () => {
    expect(LESSONS.map((item) => item.id)).toEqual([
      'python-hello',
      'git-basics',
      'chat-completion',
      ...TRACK_IDS,
    ]);
    for (const id of TRACK_IDS) {
      const item = lesson(id);
      expect(item.track).toEqual({ ko: 'LLM App', en: 'LLM App' });
      expect(item.runtime).toBe('python');
      expect(item.entry).toBe('app.py');
      expect(item.panels).toEqual(['completion', 'output']);
      expect(item.completion?.mode).toBe('mock');
      expect(item.completion?.model).toBe('gpt-4.1-mini');
      expect(item.missions.length).toBeGreaterThanOrEqual(4);
      expect(item.body).toMatch(/^##\s/m);
      expect(item.body).toMatch(/^\|\s*---/m);
      expect(item.body).toMatch(/^```/m);
    }
  });

  it('counts the five chapters in order', () => {
    expect(TRACK_IDS.map((id) => lesson(id).order)).toEqual([4, 5, 6, 7, 8]);
    expect(lesson('python-hello').order).toBe(1);
    expect(lesson('chat-completion').track).toBeUndefined();
  });

  it('never ships a real API key or a stored key field', () => {
    for (const id of TRACK_IDS) {
      const item = lesson(id);
      const dump = JSON.stringify(item);
      expect(dump).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
      expect(dump).not.toMatch(/apiKey/i);
      expect(dump).not.toMatch(/Bearer\s+sk-[A-Za-z0-9]{8,}/);
    }
  });

  it('talks to a real provider from every client (Live Mode plumbing)', () => {
    for (const id of TRACK_IDS) {
      const client = lesson(id).files['openai_client.py'];
      expect(client).toContain('LLM_BASE_URL');
      expect(client).toContain('LLM_API_KEY');
      expect(client).toContain('LLM_MODE');
      expect(client).toContain('pyfetch');
      expect(client).toContain('Bearer');
      expect(client).toContain('REQUEST_TIMEOUT');
    }
  });
});

describe('the shared client behaviour (chapter 1 files)', () => {
  const chat = () => lesson('llm-app-chat');

  const runClient = (code: string, env: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-client-'));
    for (const [name, content] of Object.entries(chat().files)) writeFileSync(join(dir, name), content);
    writeFileSync(join(dir, 'probe.py'), code);
    return execFileSync('python3', ['probe.py'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LLM_MODE: 'mock', LLM_MODEL: 'm', LLM_API_KEY: '', ...env },
    });
  };

  it('computes the answer from the amounts and counts in the question', () => {
    const out = runClient(
      [
        'import asyncio, json, openai_client as api',
        'schema = {"type": "object", "properties": {"answer": {"type": "string"}},',
        '          "required": ["answer"], "additionalProperties": False}',
        'fmt = api.json_schema("chat_answer", schema)',
        'for question in [',
        '    "샌드위치 한 개가 4,000원이야. 두 개면 얼마야?",',
        '    "샌드위치 한 개가 4,000원이야. 세 개면 얼마야?",',
        '    "7,200원과 4,800원을 더해 줘.",',
        '    "안녕?",',
        ']:',
        '    body = [{"role": "user", "content": question}]',
        '    response = asyncio.run(api.complete(body, response_format=fmt))',
        '    print(json.loads(api.first_message(response)["content"])["answer"])',
      ].join('\n'),
    );
    expect(out).toContain('8,000원이에요');
    expect(out).toContain('12,000원이에요');
    expect(out).toContain('7,200원 + 4,800원 = 12,000원이에요');
    // A question without money gets an honest "this mock only adds amounts" reply
    // that itself carries no amount at all.
    const last = out.trim().split('\n').at(-1) ?? '';
    expect(last).toContain('금액 계산만 흉내 냅니다');
    expect(last).not.toMatch(/\d,\d{3}원/);
  });

  it('answers in the schema the caller sent, and only with its properties', () => {
    const out = runClient(
      [
        'import asyncio, json, openai_client as api',
        'schema = {"type": "object", "properties": {"answer": {"type": "string"}, "mood": {"type": "string"}},',
        '          "required": ["answer", "mood"], "additionalProperties": False}',
        'fmt = api.json_schema("chat_answer", schema)',
        'body = [{"role": "user", "content": "2,000원 두 개면?"}]',
        'response = asyncio.run(api.complete(body, response_format=fmt))',
        'print(api.first_message(response)["content"])',
      ].join('\n'),
    );
    expect(JSON.parse(out.trim())).toEqual({ answer: '2,000원 × 2개 = 4,000원이에요.', mood: null });
  });

  it('rejects a broken strict schema the way the real API does', () => {
    const out = runClient(
      [
        'import asyncio, openai_client as api',
        'schema = {"type": "object", "properties": {"answer": {"type": "string"}}, "required": ["answer"]}',
        'try:',
        '    asyncio.run(api.complete([{"role": "user", "content": "4,000원 두 개"}],',
        '                             response_format=api.json_schema("chat_answer", schema)))',
        'except api.ApiError as error:',
        '    print("ERR", error)',
        'schema2 = {"type": "object", "properties": {"answer": {"type": "string"}},',
        '           "required": [], "additionalProperties": False}',
        'try:',
        '    asyncio.run(api.complete([{"role": "user", "content": "4,000원 두 개"}],',
        '                             response_format=api.json_schema("chat_answer", schema2)))',
        'except api.ApiError as error:',
        '    print("ERR2", error)',
      ].join('\n'),
    );
    expect(out).toContain("ERR HTTP 400: Invalid schema for response_format 'chat_answer'");
    expect(out).toContain('additionalProperties');
    expect(out).toContain("ERR2 HTTP 400: Invalid schema for response_format 'chat_answer'");
    expect(out).toContain("'answer' is not present in 'required'");
  });

  it('points at the caller’s Base URL in Live Mode and masks the key', () => {
    const out = runClient(
      [
        'import openai_client as api',
        'print("endpoint", api.endpoint())',
        'print("key", api.mask_key())',
        'print("auth", api.build_request([{"role": "user", "content": "x"}])["headers"])',
      ].join('\n'),
      { LLM_MODE: 'live', LLM_BASE_URL: 'https://api.openai.com/v1', LLM_API_KEY: 'sk-test-SECRET-123456' },
    );
    expect(out).toContain('endpoint https://api.openai.com/v1/chat/completions');
    expect(out).toContain('key sk-t••••3456');
    expect(out).toContain("'Authorization': 'Bearer sk-test-SECRET-123456'");
    // the trace masks it; the request itself must carry it
    expect(out).not.toMatch(/Bearer sk-t\*+/);
  });

  it('refuses to invent a Base URL in Live Mode', () => {
    const out = runClient(
      [
        'import asyncio, openai_client as api',
        'try:',
        '    asyncio.run(api.complete([{"role": "user", "content": "x"}]))',
        'except api.ApiError as error:',
        '    print("ERR", error)',
      ].join('\n'),
      { LLM_MODE: 'live', LLM_BASE_URL: '' },
    );
    expect(out).toContain('Live Mode 에는 Base URL 이 필요합니다');
  });
});

describe('chapter 2 — the mock reads the image part', () => {
  const client = () => lesson('llm-app-image').files['openai_client.py'];

  it('cannot answer without a photo, answers with one, and rejects a broken url', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-img-'));
    for (const [name, content] of Object.entries(lesson('llm-app-image').files)) {
      writeFileSync(join(dir, name), content);
    }
    expect(client()).toContain('image_url');
    writeFileSync(
      join(dir, 'probe.py'),
      [
        'import asyncio, json, openai_client as api',
        'schema = {"type": "object", "properties": {"answer": {"type": "string"}},',
        '          "required": ["answer"], "additionalProperties": False}',
        'fmt = api.json_schema("image_answer", schema)',
        'def ask(content):',
        '    body = [{"role": "user", "content": content}]',
        '    return json.loads(api.first_message(asyncio.run(api.complete(body, response_format=fmt)))["content"])["answer"]',
        'print("TEXT", ask("영수증에 적힌 날짜만 알려줘."))',
        'print("PHOTO", ask([{"type": "text", "text": "영수증에 적힌 날짜만 알려줘."},',
        '                    {"type": "image_url", "image_url": {"url": "https://example.test/r.jpg"}}]))',
        'print("TOTAL", ask([{"type": "text", "text": "합계만 알려줘."},',
        '                    {"type": "image_url", "image_url": {"url": data_url}}]))'.replace('data_url', '"data:image/jpeg;base64,AAAA"'),
        'try:',
        '    ask([{"type": "text", "text": "날짜"}, {"type": "image_url", "image_url": {"url": "ftp://nope"}}])',
        'except api.ApiError as error:',
        '    print("ERR", error)',
      ].join('\n'),
    );
    const out = execFileSync('python3', ['probe.py'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, LLM_MODE: 'mock', LLM_MODEL: 'm', LLM_API_KEY: '' },
    });
    expect(out).toContain('TEXT 사진을 받지 못해');
    expect(out).toContain('PHOTO 영수증 날짜는 2026년 12월 9일이에요.');
    expect(out).toContain('TOTAL 영수증에 인쇄된 합계는 12,000원이에요.');
    expect(out).toContain('ERR HTTP 400: Invalid value for');
  });
});

describe('chapter 3 — the mock returns receipt fields, the app verifies them', () => {
  it('verifies whatever the fixture says, not a constant', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-receipt-'));
    for (const [name, content] of Object.entries(lesson('llm-app-orchestration').files)) {
      writeFileSync(join(dir, name), content);
    }
    writeFileSync(
      join(dir, 'probe.py'),
      [
        'import json, receipt',
        'print("SUM", receipt.verify_receipt({"receipt_date": "2026-12-09",',
        '      "line_amounts": [1000, 2000, 3000], "printed_total": 6000})["total_matches"])',
        'print("MISMATCH", receipt.verify_receipt({"receipt_date": "2026-12-09",',
        '      "line_amounts": [1000, 2000], "printed_total": 6000})["total_matches"])',
        'print("UNKNOWN", receipt.verify_receipt({"receipt_date": None,',
        '      "line_amounts": [], "printed_total": None})["total_matches"])',
        'print("DATE", receipt.verify_receipt({"receipt_date": "1999-01-01",',
        '      "line_amounts": [1], "printed_total": 1}, "2026-12-09")["date_matches"])',
        'try:',
        '    receipt.verify_receipt({"receipt_date": None, "line_amounts": ["x"], "printed_total": 1})',
        'except ValueError as error:',
        '    print("ERR", error)',
      ].join('\n'),
    );
    const out = execFileSync('python3', ['probe.py'], { cwd: dir, encoding: 'utf8' });
    expect(out).toContain('SUM True');
    expect(out).toContain('MISMATCH False');
    expect(out).toContain('UNKNOWN None');
    expect(out).toContain('DATE False');
    expect(out).toContain('ERR line_amounts');
  });
});

describe('chapter 4 — tool calls, call ids and tampering', () => {
  const toolLesson = () => lesson('llm-app-tools');

  it('echoes the tool result the caller sent, so tampering shows', () => {
    const base = runLesson(toolLesson());
    expect(base.stdout).toContain('VERDICT: PASS');

    const tampered = runLesson(toolLesson(), {
      edits: [
        {
          path: 'app.py',
          find: 'json.dumps({"total": total})',
          replace: 'json.dumps({"total": 11000})',
        },
      ],
    });
    expect(tampered.stdout).toContain('합계는 11,000원이에요');
    expect(tampered.stdout).toContain('VERDICT: FAIL');
  });

  it('rejects a tool message whose call id does not belong to the request', () => {
    const broken = runLesson(toolLesson(), {
      edits: [{ path: 'app.py', find: 'call["id"]', replace: '"call_lab_other"' }],
    });
    expect(broken.stdout).toContain("messages with role 'tool' must be a response");
  });
});

describe.skipIf(!hasPython)('every lesson runs and every mission can be reached', () => {
  interface Experiment {
    variant?: Variant;
    /** Mission ids this run is meant to satisfy. */
    satisfies: string[];
    expect: string[];
  }

  const experiments: Record<string, Experiment[]> = {
    'llm-app-chat': [
      {
        satisfies: ['chat-run'],
        expect: ['answer:', 'response_format: json_schema', 'answer number: 8000'],
      },
      {
        variant: {
          edits: [{ path: 'app.py', find: '    "additionalProperties": False,\n', replace: '' }],
        },
        satisfies: ['chat-schema-400'],
        expect: ['HTTP 400', 'response_format'],
      },
      {
        variant: { env: { LLM_USER: '샌드위치 한 개가 4,000원이야. 세 개면 얼마야?' } },
        satisfies: ['chat-count'],
        expect: ['answer number: 12000'],
      },
      {
        variant: {
          edits: [{ path: 'app.py', find: ', response_format=answer_format)', replace: ')' }],
        },
        satisfies: ['chat-parse'],
        expect: ['[parse] 실패'],
      },
    ],
    'llm-app-image': [
      {
        satisfies: ['image-run', 'image-date'],
        expect: ['content parts: text, image_url', 'answer:', 'date: 2026-12-09'],
      },
      {
        variant: { edits: [{ path: 'app.py', find: 'if image:', replace: 'if False:' }] },
        satisfies: ['image-no-photo'],
        expect: ['[photo] 없음', 'content parts: text'],
      },
      {
        variant: { env: { LLM_USER: '영수증에 인쇄된 합계만 알려줘.' } },
        satisfies: ['image-total'],
        expect: ['answer number: 12000'],
      },
    ],
    'llm-app-orchestration': [
      {
        satisfies: ['receipt-extract', 'receipt-verify'],
        expect: ['receipt_date: 2026-12-09', 'printed_total: 12000', 'total_matches: True'],
      },
      {
        variant: {
          edits: [{ path: 'receipt.py', find: '"printed_total": 12000,', replace: '"printed_total": 13000,' }],
        },
        satisfies: ['receipt-mismatch'],
        expect: ['total_matches: False'],
      },
      {
        variant: {
          edits: [{ path: 'receipt.py', find: '"printed_total": 12000,', replace: '"printed_total": None,' }],
        },
        satisfies: ['receipt-null'],
        expect: ['total_matches: None'],
      },
    ],
    'llm-app-tools': [
      {
        satisfies: ['tool-request', 'tool-execute', 'tool-answer'],
        expect: ['[tool] name: sum_amounts', '[tool] total: 12000', 'VERDICT: PASS'],
      },
      {
        variant: { edits: [{ path: 'app.py', find: 'call["id"]', replace: '"call_lab_other"' }] },
        satisfies: ['tool-bad-id'],
        expect: ["role 'tool'"],
      },
      {
        variant: {
          edits: [{ path: 'app.py', find: 'json.dumps({"total": total})', replace: 'json.dumps({"total": 11000})' }],
        },
        satisfies: ['tool-tamper'],
        expect: ['VERDICT: FAIL'],
      },
    ],
    'llm-app-receipt': [
      {
        satisfies: ['e2e-tool', 'e2e-verify', 'e2e-answer', 'e2e-pass'],
        expect: [
          'verify_receipt',
          '[server] calculated_total: 12000',
          'answer:',
          '"date_matches"',
          'VERDICT: PASS',
        ],
      },
      {
        variant: {
          edits: [
            {
              path: 'app.py',
              find: 'json.dumps(checked, ensure_ascii=False)',
              replace: 'json.dumps({**checked, "calculated_total": 11000}, ensure_ascii=False)',
            },
          ],
        },
        satisfies: ['e2e-fail'],
        expect: ['VERDICT: FAIL'],
      },
    ],
  };

  for (const id of TRACK_IDS) {
    it(`${id}: runs in Mock Mode and reaches every mission`, () => {
      const item = lesson(id);
      const reached = new Map<string, RunResult>();
      for (const experiment of experiments[id]) {
        const run = runLesson(item, experiment.variant);
        for (const needle of experiment.expect) {
          expect(run.stdout, `${id} should print ${needle}`).toContain(needle);
        }
        expect(run.trace.some((event) => event.kind === 'request'), `${id} writes a request`).toBe(true);
        // A run that is meant to end in a 400 has an error event instead of a response.
        expect(
          run.trace.some((event) => event.kind === 'response' || event.kind === 'error'),
          `${id} writes a response or an error`,
        ).toBe(true);
        expect(run.trace.some((event) => event.kind === 'step'), `${id} writes steps`).toBe(true);
        for (const missionId of experiment.satisfies) reached.set(missionId, run);
      }

      for (const mission of item.missions) {
        const run = reached.get(mission.id);
        expect(run, `${id}/${mission.id} has a run that should satisfy it`).toBeTruthy();
        const state = stateFor(run!.files, run!.stdout);
        expect(evaluateCheck(mission.check, state), `${id}/${mission.id} check`).toBe(true);
      }
    });
  }

  it('records a masked request and a step log for the panel', () => {
    const run = runLesson(lesson('llm-app-chat'));
    const request = run.trace.find((event) => event.kind === 'request')?.data as
      | { body?: { messages?: unknown[] } }
      | undefined;
    expect(request?.body?.messages?.length).toBe(2);
    const steps = run.trace.filter((event) => event.kind === 'step');
    expect(steps.length).toBeGreaterThanOrEqual(5);
    expect(steps.every((step) => typeof step.data.label === 'string')).toBe(true);

    const receiptRun = runLesson(lesson('llm-app-receipt'));
    const requestBody = JSON.stringify(
      receiptRun.trace.find((event) => event.kind === 'request')?.data ?? {},
    );
    expect(requestBody).toContain('image_url');
    expect(requestBody).toContain('verify_receipt');
  });

  it('hides a long Base64 photo from the trace', () => {
    const longBase64 = 'A'.repeat(4000);
    const run = runLesson(lesson('llm-app-image'), {
      edits: [
        { path: 'photo.py', find: 'RECEIPT_PHOTO_BASE64 = ""', replace: `RECEIPT_PHOTO_BASE64 = "${longBase64}"` },
      ],
    });
    const dump = JSON.stringify(run.trace);
    expect(dump).not.toContain(longBase64);
    expect(dump).toContain('Base64');
  });
});
