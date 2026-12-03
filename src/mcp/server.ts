#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import {
  STATE,
  asRow,
  asRows,
  countSuperseded,
  findRegulations,
  getArticles,
  getMeta,
  getRegulation,
  hasBookcdNorm,
  hasMissingSince,
  openDb,
  resolveDbPath,
  searchArticles,
  type Regulation,
} from './db.js';
import { cacheInfo, fetchFormFile } from './download.js';

/**
 * 상명대학교 규정 조회 MCP 서버 (stdio).
 *
 * 상시 서버가 없다. 클라이언트가 필요할 때만 이 프로세스를 띄우고,
 * 야간에 만들어진 로컬 DB를 읽어 응답한다.
 */

/** PORT가 지정되면 Streamable HTTP, 아니면 stdio로 뜬다(파일 끝의 트랜스포트 선택 참조). */
const port = Number(process.env.PORT ?? 0);
const HTTP_MODE = port > 0;

const db = openDb();
const meta = getMeta(db);

/** 출력 상단에 데이터 기준 시점을 밝힌다. 최신 개정이 빠졌을 수 있음을 알리기 위함. */
const STALENESS = meta.built_at
  ? `데이터 기준: ${meta.built_at.slice(0, 10)} (원문: https://rule.smu.ac.kr)`
  : '데이터 기준 시점 미상';

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });

/** 구판(개정으로 대체돼 원본 목록에서 사라진 판본)을 제외하는 조건. */
const LIVE_ONLY = hasMissingSince(db) ? 'AND missing_since IS NULL' : '';

/** 분류 열. 원본 bookcd에는 오분류가 있어 보정값을 쓴다(예전 캐시에는 없다). */
const BOOKCD_COL = hasBookcdNorm(db) ? 'bookcd_norm' : 'bookcd AS bookcd_norm';

function fmtRegulation(r: Regulation): string {
  const state = r.statecd === STATE.repealed ? '폐지' : '현행';
  const kind = r.bookcd_norm ?? r.bookcd;
  const rev = r.revcha ? `${r.revcd ?? ''} ${r.revcha}차` : (r.revcd ?? '');
  return [
    `${r.title} [${r.bookcode ?? '-'}]`,
    `  구분: ${kind ?? '-'} / ${state}`,
    `  ${rev.trim()} · 공포 ${r.promuldt ?? '-'} · 시행 ${r.startdt ?? '-'}`,
    `  소관: ${r.deptname ?? '-'}  (bookid: ${r.bookid})`,
  ].join('\n');
}

/**
 * 서버 인스턴스를 만든다.
 *
 * HTTP(stateless) 모드에서는 요청마다 새 인스턴스와 트랜스포트가 필요하다.
 * 하나를 재사용하면 첫 응답 뒤 트랜스포트가 닫혀 이후 요청이 조용히 실패한다.
 */
function buildServer(): McpServer {
const server = new McpServer({ name: 'smu-rule-mcp', version: '0.1.0' });

server.registerTool(
  'search_regulation',
  {
    title: '규정 조문 검색',
    description:
      '상명대학교 규정을 조문 단위로 전문검색한다. 어느 규정 몇 조에 해당 내용이 있는지 특정해 돌려준다.',
    inputSchema: {
      query: z.string().describe('검색어 (예: 장학금, 휴학, 징계위원회)'),
      limit: z.number().int().min(1).max(50).optional().describe('최대 결과 수 (기본 10)'),
      include_repealed: z.boolean().optional().describe('폐지 규정 포함 여부 (기본 false)'),
      type: z.enum(['정관', '규정', '시행세칙', '내규']).optional().describe('규정 종류 한정'),
    },
  },
  async ({ query, limit, include_repealed, type }) => {
    const hits = searchArticles(db, query, {
      limit,
      state: include_repealed ? undefined : STATE.current,
      bookcd: type,
    });
    if (hits.length === 0) return text(`"${query}"에 해당하는 조문이 없습니다.\n${STALENESS}`);

    const body = hits
      .map((h, i) => {
        const head = h.heading ? ` (${h.heading})` : '';
        const snippet = h.body.replace(/\s+/g, ' ').slice(0, 400);
        return `${i + 1}. ${h.title} ${h.article_label}${head}\n   ${snippet}${
          h.body.length > 400 ? '…' : ''
        }\n   bookid: ${h.bookid}`;
      })
      .join('\n\n');
    return text(`"${query}" 검색 결과 ${hits.length}건\n${STALENESS}\n\n${body}`);
  },
);

server.registerTool(
  'get_regulation_text',
  {
    title: '규정 전문 조회',
    description: '규정 하나의 전문을 조문 순서대로 돌려준다. bookid 또는 규정명으로 지정한다.',
    inputSchema: {
      bookid: z.string().optional().describe('규정 ID (검색 결과에 포함됨)'),
      title: z.string().optional().describe('규정명 (부분 일치, bookid가 없을 때 사용)'),
      article: z.string().optional().describe('특정 조만 조회 (예: 제12조)'),
    },
  },
  async ({ bookid, title, article }) => {
    let reg = bookid ? getRegulation(db, bookid) : undefined;
    if (!reg && title) {
      const found = findRegulations(db, { title, limit: 5 });
      if (found.length === 0) return text(`"${title}"에 해당하는 규정이 없습니다.`);
      // "학칙"은 "대학원 학칙"에도 부분 일치한다. 정확히 같은 이름이 있으면 그것을 쓴다.
      const exact = found.filter((r) => r.title === title);
      if (exact.length === 1) found.splice(0, found.length, exact[0]);
      if (found.length > 1) {
        return text(
          `여러 규정이 일치합니다. bookid로 다시 지정하세요.\n\n` +
            found.map(fmtRegulation).join('\n\n'),
        );
      }
      reg = found[0];
    }
    if (!reg) return text('bookid 또는 title 중 하나를 지정해야 합니다.');

    let arts = getArticles(db, reg.bookid);
    if (article) {
      const norm = article.replace(/\s/g, '');
      arts = arts.filter((a) => a.article_label.replace(/\s/g, '') === norm);
      if (arts.length === 0) return text(`${reg.title}에 ${article}이(가) 없습니다.`);
    }

    // bookid로 직접 지정하면 구판도 조회된다. 현행으로 오인하지 않도록 알린다.
    const superseded = reg.missing_since
      ? `\n⚠ 이 판본은 ${reg.missing_since.slice(0, 10)} 수집 시점부터 원본 목록에서 확인되지 않습니다. ` +
        `개정으로 대체된 구판일 수 있습니다. 같은 이름으로 다시 조회하면 현행 판본이 나옵니다.`
      : '';
    const head = `${fmtRegulation(reg)}\n${STALENESS}${superseded}`;
    const body = arts.map((a) => a.body).join('\n\n');
    return text(`${head}\n\n${'─'.repeat(50)}\n\n${body}`);
  },
);

server.registerTool(
  'list_regulations',
  {
    title: '규정 목록',
    description: '규정 목록을 규정명·소관부서·종류로 걸러 돌려준다.',
    inputSchema: {
      title: z.string().optional().describe('규정명 부분 일치'),
      dept: z.string().optional().describe('소관부서 부분 일치 (예: 학사운영팀)'),
      type: z.enum(['정관', '규정', '시행세칙', '내규']).optional(),
      include_repealed: z.boolean().optional().describe('폐지 규정 포함 (기본 false)'),
      include_superseded: z
        .boolean()
        .optional()
        .describe('개정으로 대체된 구판 포함 (기본 false)'),
      limit: z.number().int().min(1).max(300).optional(),
    },
  },
  async ({ title, dept, type, include_repealed, include_superseded, limit }) => {
    const rows = findRegulations(db, {
      title,
      dept,
      bookcd: type,
      state: include_repealed ? undefined : STATE.current,
      includeSuperseded: include_superseded,
      limit,
    });
    if (rows.length === 0) return text('조건에 맞는 규정이 없습니다.');
    return text(`${rows.length}건\n${STALENESS}\n\n${rows.map(fmtRegulation).join('\n\n')}`);
  },
);

server.registerTool(
  'get_recent_amendments',
  {
    title: '최신 제·개정 정보',
    description: '최근 제·개정된 규정을 공포일 역순으로 돌려준다.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional().describe('기본 20'),
      since: z.string().optional().describe('이 날짜 이후만 (YYYY-MM-DD)'),
    },
  },
  async ({ limit, since }) => {
    const rows = asRows<Regulation>(
      db
        .prepare(
          `SELECT bookid, bookcode, bookcd, ${BOOKCD_COL},
                  title, revcd, revcha, statecd, promuldt, startdt, deptname
             FROM regulations
            WHERE statecd = ? AND promuldt IS NOT NULL ${LIVE_ONLY} ${since ? 'AND promuldt >= ?' : ''}
            ORDER BY promuldt DESC
            LIMIT ?`,
        )
        .all(...(since ? [STATE.current, since] : [STATE.current]), Math.min(limit ?? 20, 100)),
    );
    if (rows.length === 0) return text('해당 기간의 제·개정 정보가 없습니다.');
    return text(`최근 제·개정 ${rows.length}건\n${STALENESS}\n\n${rows.map(fmtRegulation).join('\n\n')}`);
  },
);

server.registerTool(
  'list_repealed',
  {
    title: '폐지 규정 목록',
    description: '폐지된 규정 목록을 돌려준다.',
    inputSchema: {
      title: z.string().optional().describe('규정명 부분 일치'),
      limit: z.number().int().min(1).max(300).optional(),
    },
  },
  async ({ title, limit }) => {
    const rows = findRegulations(db, { title, state: STATE.repealed, limit });
    if (rows.length === 0) return text('조건에 맞는 폐지 규정이 없습니다.');
    return text(`폐지 규정 ${rows.length}건\n${STALENESS}\n\n${rows.map(fmtRegulation).join('\n\n')}`);
  },
);

server.registerTool(
  'list_forms',
  {
    title: '별표·서식 목록',
    description:
      '규정에 딸린 별표·서식(HWP)의 목록을 돌려준다. 파일은 download_form으로 내려받는다.',
    inputSchema: {
      title: z.string().optional().describe('규정명 부분 일치'),
      keyword: z.string().optional().describe('별표·서식 파일명 부분 일치'),
      limit: z.number().int().min(1).max(200).optional(),
    },
  },
  async ({ title, keyword, limit }) => {
    const conds: string[] = [];
    const args: (string | number)[] = [];
    if (title) {
      conds.push('title LIKE ?');
      args.push(`%${title}%`);
    }
    if (keyword) {
      conds.push('pcfilename LIKE ?');
      args.push(`%${keyword}%`);
    }
    const rows = db
      .prepare(
        `SELECT serverfile, pcfilename, title, bookcode, promuldt
           FROM forms
          ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
          ORDER BY ordsort LIMIT ?`,
      )
      .all(...args, Math.min(limit ?? 30, 200)) as {
      serverfile: string;
      pcfilename: string;
      title: string | null;
      bookcode: string | null;
      promuldt: string | null;
    }[];

    if (rows.length === 0) return text('조건에 맞는 별표·서식이 없습니다.');
    const body = rows
      .map((r) => `· ${r.pcfilename}\n    규정: ${r.title ?? '-'} [${r.bookcode ?? '-'}] · ${r.serverfile}`)
      .join('\n');
    return text(`별표·서식 ${rows.length}건\n${STALENESS}\n\n${body}`);
  },
);

server.registerTool(
  'download_form',
  {
    title: '별표·서식 파일 내려받기',
    description:
      '별표·서식 HWP 파일을 내려받아 원래 파일명으로 저장하고 경로를 돌려준다. ' +
      'serverfile은 list_forms 결과에 포함되어 있다. ' +
      '이 도구만 원본 시스템에 접속하며, 받은 파일은 영구 캐시되어 재요청 시 다시 받지 않는다.',
    inputSchema: {
      serverfile: z.string().describe('서버 파일 ID (예: 110294380.hwp)'),
      output_dir: z
        .string()
        .optional()
        .describe(
          '저장할 디렉터리. 생략하면 사용자가 접근 가능한 기본 위치에 저장한다. ' +
            'HTTP 모드에서는 지정할 수 없다.',
        ),
    },
  },
  async ({ serverfile, output_dir }) => {
    // HTTP 모드의 호출자는 서버 호스트의 사용자가 아니다. 저장 위치를
    // 고르게 하면 원격에서 서버 파일 시스템 아무 곳에나 쓸 수 있게 된다.
    if (HTTP_MODE && output_dir !== undefined) {
      return text(
        'HTTP 모드에서는 output_dir을 지정할 수 없습니다. ' +
          '서버 운영자가 SMU_FORM_DIR로 정한 위치에 저장됩니다.',
      );
    }

    const row = asRow<{ serverfile: string; pcfilename: string; title: string | null }>(
      db
        .prepare('SELECT serverfile, pcfilename, title FROM forms WHERE serverfile = ?')
        .get(serverfile),
    );
    if (!row) {
      return text(
        `serverfile "${serverfile}"을(를) 찾을 수 없습니다. list_forms로 먼저 확인하세요.`,
      );
    }

    try {
      const r = await fetchFormFile(row.serverfile, row.pcfilename, output_dir);
      return text(
        [
          `${row.pcfilename}`,
          `  규정: ${row.title ?? '-'}`,
          `  저장 위치: ${r.path}`,
          `  크기: ${(r.bytes / 1024).toFixed(1)} KB${r.cached ? ' (캐시됨, 원본 접속 없음)' : ''}`,
          '',
          '한글(HWP) 파일입니다. 위 경로에서 바로 열 수 있습니다.',
          ...(HTTP_MODE ? [] : ['다른 위치에 두려면 output_dir을 지정하세요.']),
          '저작권은 상명대학교에 있습니다.',
        ].join('\n'),
      );
    } catch (err) {
      return text(`내려받기에 실패했습니다: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
);

server.registerTool(
  'get_data_status',
  {
    title: '데이터 상태',
    description: '로컬 규정 DB의 수집 시점과 수록 건수를 돌려준다.',
    inputSchema: {},
  },
  async () => {
    const n = (t: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    const superseded = countSuperseded(db);
    return text(
      [
        `DB 경로: ${resolveDbPath()}`,
        `수집 시각: ${meta.built_at ?? '미상'}`,
        `규정 ${n('regulations') - superseded}건 · 조문 ${n('articles')}건 · 별표/서식 ${n('forms')}건`,
        ...(superseded > 0
          ? [`구판 ${superseded}건 (개정으로 대체돼 목록에서 사라진 판본. 기본 조회에서 제외됨)`]
          : []),
        `별표 캐시: ${cacheInfo().files}개 파일 (${(cacheInfo().bytes / 1024 / 1024).toFixed(1)} MB)`,
        '',
        '이 데이터는 수집 시점의 사본입니다. 법적 효력을 갖는 것은',
        '상명대학교가 게시한 원문(https://rule.smu.ac.kr)뿐입니다.',
      ].join('\n'),
    );
  },
);

  return server;
}

/**
 * 트랜스포트 선택.
 *
 * 기본은 stdio다. 데스크톱 앱·CLI처럼 프로세스를 직접 띄우는 클라이언트가 쓴다.
 * PORT가 지정되면 Streamable HTTP로 뜬다. claude.ai나 ChatGPT처럼 브라우저에서
 * 쓰는 클라이언트는 로컬 프로세스를 띄울 수 없어 접근 가능한 URL이 필요하다.
 *
 * HTTP 모드의 접근 통제:
 * - 기본 바인딩은 루프백(127.0.0.1)이다. 외부에 열려면 SMU_HTTP_HOST를 지정한다.
 * - Host 헤더를 허용 목록과 대조해 DNS 리바인딩을 막는다. 공개 도메인으로
 *   운영하면 SMU_HTTP_ALLOWED_HOSTS에 그 도메인을 넣는다.
 * - SMU_HTTP_TOKEN을 지정하면 같은 값의 Bearer 토큰이 있는 요청만 받는다.
 * - 요청 본문은 MAX_BODY_BYTES까지만 받는다. 본문을 여기서 직접 파싱하므로
 *   SDK의 크기 제한이 적용되지 않는다.
 */
if (HTTP_MODE) {
  const { StreamableHTTPServerTransport } = await import(
    '@modelcontextprotocol/sdk/server/streamableHttp.js'
  );
  const { createServer } = await import('node:http');
  const { createHash, timingSafeEqual } = await import('node:crypto');

  const host = process.env.SMU_HTTP_HOST || '127.0.0.1';
  const isLoopback = ['127.0.0.1', '::1', 'localhost'].includes(host);

  // Host 헤더는 포트까지 포함해 정확히 비교한다(대소문자 무시).
  const allowedHosts = new Set([
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
    ...(process.env.SMU_HTTP_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean),
  ].map((h) => h.toLowerCase()));

  /** MCP 요청은 작은 JSON이다. 1 MiB면 충분하다. */
  const MAX_BODY_BYTES = 1024 * 1024;

  const reply = (
    res: import('node:http').ServerResponse,
    status: number,
    body: object,
    headers: Record<string, string> = {},
  ) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const token = process.env.SMU_HTTP_TOKEN ?? '';
  // 길이가 달라도 비교 시간이 같도록 해시끼리 비교한다.
  const digest = (s: string) => createHash('sha256').update(s).digest();
  const expected = digest(`Bearer ${token}`);
  const authorized = (header: string | undefined): boolean =>
    !token || timingSafeEqual(digest(header ?? ''), expected);

  if (!isLoopback && !token) {
    console.error(
      `경고: ${host}에 바인딩했지만 SMU_HTTP_TOKEN이 없습니다. ` +
        '포트에 닿는 누구나 도구를 호출할 수 있습니다. 토큰을 지정하거나 앞단에서 인증을 거세요.',
    );
  }

  createServer((req, res) => {
    if (req.url?.startsWith('/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, name: 'smu-rule-mcp' }));
      return;
    }
    // 아래 검사는 모두 본문을 읽기 전에 한다. 거부할 요청에 메모리를 쓰지 않기 위함이다.
    // DNS 리바인딩: 브라우저가 보낸 요청이면 Host가 공격자 도메인이 된다.
    if (!allowedHosts.has((req.headers.host ?? '').toLowerCase())) {
      reply(res, 403, { error: 'host not allowed' });
      req.resume();
      return;
    }
    if (!authorized(req.headers.authorization)) {
      reply(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      req.resume();
      return;
    }
    if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      reply(res, 413, { error: 'payload too large' }, { Connection: 'close' });
      req.resume();
      return;
    }

    // Content-Length가 없거나(chunked) 거짓이어도 실제로 받은 양으로 다시 끊는다.
    const chunks: Buffer[] = [];
    let received = 0;
    let tooLarge = false;
    req.on('data', (c: Buffer) => {
      if (tooLarge) return;
      received += c.length;
      if (received > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        res.on('finish', () => req.destroy());
        reply(res, 413, { error: 'payload too large' }, { Connection: 'close' });
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return;
      let body: unknown;
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      } catch {
        body = undefined;
      }
      void (async () => {
        // 요청마다 새로 만들고 끝나면 정리한다(상태 없는 처리).
        const s = buildServer();
        const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on('close', () => {
          void t.close();
          void s.close();
        });
        await s.connect(t);
        await t.handleRequest(req, res, body);
      })().catch((err: unknown) => {
        console.error('요청 처리 실패:', err);
        if (!res.headersSent) reply(res, 500, { error: 'internal error' });
        else res.end();
      });
    });
  }).listen(port, host, () => {
    const shown = host.includes(':') ? `[${host}]` : host;
    console.error(
      `smu-rule-mcp: http://${shown}:${port} (Streamable HTTP` +
        `${token ? ', 토큰 인증' : ''})`,
    );
  });
} else {
  const transport = new StdioServerTransport();
  await buildServer().connect(transport);
}
