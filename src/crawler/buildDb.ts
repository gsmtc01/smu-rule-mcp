import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { SCHEDULE } from './config.js';
import { CrawlAbort, PoliteFetcher } from './politeFetch.js';
import { initSession, ensureSession } from './session.js';
import {
  fetchFormList,
  fetchNoFormText,
  fetchRegulationList,
  fetchRegulationText,
  type RegulationRow,
} from './endpoints.js';
import { extractArticles, extractAttachments } from './parse.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const DB_PATH = process.env.SMU_DB_PATH ?? resolve(ROOT, 'data/smu-rule.sqlite');
const SCHEMA_PATH = resolve(__dirname, '../db/schema.sql');

const SCHEMA_VERSION = '3';
const CRAWLER_VERSION = '1.0.0';

function log(msg: string): void {
  console.error(`[${new Date().toISOString()}] ${msg}`);
}

/**
 * 제목 접미사로 규정 종류를 보정한다.
 *
 * 원본의 bookcd에는 오분류가 있다. "ESG연구소 규정"·"마이크로전공에 관한 시행세칙"이
 * 정관으로, "상명대학교산학협력단 정관"이 규정으로 등록돼 있는 식이다(현행 301건 중 9건).
 * 규칙성이 없어 원본 입력 오류로 보이며, 그대로 두면 type 필터가 조용히 어긋난다.
 *
 * 원본 값은 bookcd에 그대로 남기고 보정값을 따로 둔다. 판정 근거는 제목 접미사뿐이며,
 * "학칙"·"학생 준칙"·"동문회 회칙"처럼 접미사가 네 종류에 없으면 원본 값을 그대로 쓴다.
 */
const BOOKCD_SUFFIXES = ['시행세칙', '내규', '정관', '규정'] as const;

function normalizeBookcd(title: string, bookcd: string | null): string | null {
  const t = title.trim();
  return BOOKCD_SUFFIXES.find((s) => t.endsWith(s)) ?? bookcd;
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 교내 저사용 시간대에만 수집한다. --force로만 우회할 수 있다. */
function assertWithinWindow(force: boolean): void {
  if (force) return;
  const kstHour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Seoul',
      hour: 'numeric',
      hour12: false,
    }).format(new Date()),
  );
  const { startHour, endHour } = SCHEDULE.windowKst;
  if (kstHour < startHour || kstHour >= endHour) {
    throw new CrawlAbort(
      `수집 허용 시간대(KST ${startHour}:00–${endHour}:00) 밖입니다. 현재 ${kstHour}시. ` +
        `의도한 실행이라면 --force를 사용하세요.`,
    );
  }
}

function openDb(): DatabaseSync {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  migrate(db);
  return db;
}

/**
 * 스키마 마이그레이션.
 *
 * 매 실행은 직전 배포본을 복원해 이어받으므로, schema.sql의
 * CREATE TABLE IF NOT EXISTS만으로는 이미 만들어진 테이블에 새 열이 붙지 않는다.
 * 여기서 직접 붙인다. schema.sql 쪽 정의는 새 DB를 만들 때 쓰인다.
 */
function migrate(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(regulations)`).all() as { name: string }[];
  const has = (name: string) => cols.some((c) => c.name === name);

  if (!has('missing_since')) {
    db.exec(`ALTER TABLE regulations ADD COLUMN missing_since TEXT`);
    log('스키마 마이그레이션: regulations.missing_since 추가');
  }

  if (!has('bookcd_norm')) {
    db.exec(`ALTER TABLE regulations ADD COLUMN bookcd_norm TEXT`);
    log('스키마 마이그레이션: regulations.bookcd_norm 추가');
  }
  // 이번 목록에 없는 행(구판)은 upsert가 건드리지 않으므로 여기서 함께 채운다.
  backfillBookcdNorm(db);
}

function backfillBookcdNorm(db: DatabaseSync): void {
  const rows = db
    .prepare(`SELECT bookid, title, bookcd FROM regulations WHERE bookcd_norm IS NULL`)
    .all() as { bookid: string; title: string; bookcd: string | null }[];
  if (rows.length === 0) return;

  transaction(db, () => {
    const upd = db.prepare(`UPDATE regulations SET bookcd_norm = ? WHERE bookid = ?`);
    for (const r of rows) upd.run(normalizeBookcd(r.title, r.bookcd), r.bookid);
  });
  log(`분류 보정: ${rows.length}건 채움`);
}

function transaction(db: DatabaseSync, fn: () => void): void {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function upsertRegulation(db: DatabaseSync, r: RegulationRow, fetchedAt: string): void {
  db.prepare(
    `INSERT INTO regulations (bookid, obookid, catid, bookcode, bookcd, bookcd_norm, title,
       revcd, revcha, statecd, promuldt, startdt, deptname, noformyn, ordsort, statehistoryid,
       fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(bookid) DO UPDATE SET
       title=excluded.title, bookcd_norm=excluded.bookcd_norm,
       revcd=excluded.revcd, revcha=excluded.revcha,
       statecd=excluded.statecd, promuldt=excluded.promuldt, startdt=excluded.startdt,
       deptname=excluded.deptname, ordsort=excluded.ordsort,
       statehistoryid=excluded.statehistoryid, fetched_at=excluded.fetched_at,
       -- 목록에 다시 나타났다면 구판 표시를 해제한다.
       missing_since=NULL`,
  ).run(
    r.bookid,
    r.obookid ?? null,
    r.catid ?? null,
    r.bookcode ?? null,
    r.bookcd ?? null,
    normalizeBookcd(r.title, r.bookcd ?? null),
    r.title,
    r.revcd ?? null,
    num(r.revcha),
    r.statecd ?? null,
    r.promuldt ?? null,
    r.startdt ?? null,
    r.deptname ?? null,
    r.noformyn ?? null,
    num(r.ordsort),
    r.statehistoryid ?? null,
    fetchedAt,
  );
}

/** 이미 같은 개정판(statehistoryid)의 조문을 갖고 있으면 전문을 다시 받지 않는다. */
function needsText(db: DatabaseSync, r: RegulationRow): boolean {
  const row = db
    .prepare(
      `SELECT r.statehistoryid AS shid, COUNT(a.id) AS n
         FROM regulations r LEFT JOIN articles a ON a.bookid = r.bookid
        WHERE r.bookid = ? GROUP BY r.bookid`,
    )
    .get(r.bookid) as { shid: string | null; n: number } | undefined;

  if (!row || Number(row.n) === 0) return true;
  return row.shid !== r.statehistoryid;
}

function replaceArticles(db: DatabaseSync, bookid: string, title: string, html: string): number {
  const articles = extractArticles(html);
  if (articles.length === 0) return 0;

  // contentless FTS5는 rowid로만 삭제할 수 있으므로 기존 id를 먼저 모은다.
  const oldIds = db.prepare(`SELECT id FROM articles WHERE bookid = ?`).all(bookid) as {
    id: number;
  }[];
  const delFts = db.prepare(`DELETE FROM articles_fts WHERE rowid = ?`);
  for (const { id } of oldIds) delFts.run(id);
  db.prepare(`DELETE FROM articles WHERE bookid = ?`).run(bookid);

  const insArt = db.prepare(
    `INSERT INTO articles (bookid, article_no, article_label, heading, body, amended_note, ord)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insFts = db.prepare(
    `INSERT INTO articles_fts (rowid, title, article_label, heading, body) VALUES (?, ?, ?, ?, ?)`,
  );

  for (const a of articles) {
    const info = insArt.run(
      bookid,
      a.articleNo,
      a.articleLabel,
      a.heading,
      a.body,
      a.amendedNote,
      a.ord,
    );
    insFts.run(Number(info.lastInsertRowid), title, a.articleLabel, a.heading ?? '', a.body);
  }
  return articles.length;
}

/**
 * 별표 목록 API가 forms_listed_at을 기록하기 전에 마지막으로 성공한 날.
 * 그 뒤 공포된 규정은 별표 목록이 실패하는 동안 전문 페이지에서 별표를 보충한다.
 */
const FORMS_LISTED_FALLBACK = '2026-10-18';

/**
 * 전문 페이지의 첨부 목록에서 표에 없는 별표만 추가한다.
 *
 * 이미 있는 행은 건드리지 않는다. 목록 API가 준 파일명("<별표1> (...)")이
 * 전문 페이지의 표기("[별표1] (...)", 차수 접두사 등)보다 정돈되어 있기 때문이다.
 * ordsort는 비워 둔다. list_forms가 ordsort 오름차순이라 새 별표가 위에 온다.
 */
function addFormsFromText(
  db: DatabaseSync,
  r: RegulationRow,
  html: string,
  fetchedAt: string,
): number {
  const ins = db.prepare(
    `INSERT INTO forms (serverfile, bookid, pcfilename, title, bookcode, bookcd, filecd,
       revcd, revcha, statecd, promuldt, startdt, ordsort)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL)
     ON CONFLICT(serverfile) DO NOTHING`,
  );
  let added = 0;
  for (const a of extractAttachments(html)) {
    const info = ins.run(
      a.serverfile,
      r.bookid,
      a.pcfilename,
      r.title,
      r.bookcode ?? null,
      r.bookcd ?? null,
      r.revcd ?? null,
      num(r.revcha),
      r.statecd ?? null,
      r.promuldt ?? null,
      r.startdt ?? null,
    );
    added += Number(info.changes);
  }
  db.prepare(
    `INSERT INTO form_sources (bookid, parsed_at) VALUES (?, ?)
     ON CONFLICT(bookid) DO UPDATE SET parsed_at = excluded.parsed_at`,
  ).run(r.bookid, fetchedAt);
  return added;
}

function countSuperseded(db: DatabaseSync): number {
  return Number(
    (db.prepare(`SELECT COUNT(*) AS n FROM regulations WHERE missing_since IS NOT NULL`).get() as {
      n: number;
    }).n,
  );
}

/**
 * 목록에서 사라진 규정을 구판으로 표시한다.
 *
 * upsertRegulation이 목록에 있는 행마다 fetched_at을 이번 실행 시각으로 덮으므로,
 * 그보다 오래된 행은 이번 목록에 없었던 것이다. 원본은 개정 시 새 bookid를 발급하고
 * 옛 bookid를 목록에서 빼는데 삭제 신호는 주지 않는다. 표시하지 않고 두면 구판이
 * statecd=5000(현행)인 채로 남아 검색·목록에 현행처럼 섞인다.
 *
 * 지우지는 않는다. 이 프로젝트는 폐지 규정도 이력으로 보존하며, bookid로 직접
 * 조회하면 구판 전문도 계속 볼 수 있어야 한다.
 */
function markSuperseded(db: DatabaseSync, fetchedAt: string): void {
  const stale = db
    .prepare(
      `SELECT bookid, title, revcha, promuldt FROM regulations
        WHERE fetched_at < ? AND missing_since IS NULL`,
    )
    .all(fetchedAt) as {
    bookid: string;
    title: string;
    revcha: number | null;
    promuldt: string | null;
  }[];

  if (stale.length === 0) return;

  transaction(db, () => {
    const mark = db.prepare(`UPDATE regulations SET missing_since = ? WHERE bookid = ?`);
    for (const s of stale) mark.run(fetchedAt, s.bookid);
  });

  log(`목록에서 사라진 규정 ${stale.length}건을 구판으로 표시`);
  for (const s of stale) {
    log(`  · ${s.title} (${s.bookid}, 개정 ${s.revcha ?? '?'}차 ${s.promuldt ?? '-'})`);
  }
}

async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  assertWithinWindow(force);

  const db = openDb();
  const fetcher = new PoliteFetcher();
  const fetchedAt = new Date().toISOString();

  log('세션 초기화');
  await initSession(fetcher);

  // 1) 목록: 현행 + 폐지
  //
  // 원본 목록에 같은 bookid가 두 번 실리는 일이 있다. 2026-12에는 현행 목록(A)
  // 안에서 "대학원 계약학과 운영에 관한 시행세칙"이 중복됐다. 현행과 폐지 목록
  // 사이의 중복도 같은 방식으로 막는다. 그대로 이어 붙이면 같은 규정을 두 번 받고,
  // 뒤의 행이 앞의 행을 덮으며, 목록 건수가 실제 행 수보다 많아져 verifyDb의
  // 대조에 걸린다. bookid로 중복을 없애고 먼저 나온 행(현행 목록 우선)을 쓴다.
  const all: RegulationRow[] = [];
  const seen = new Map<string, { key: string; statecd: string }>();
  for (const key of ['A', 'F'] as const) {
    const list = await fetchRegulationList(fetcher, key);
    log(`목록 ${key}: ${list.result.length}건 (total=${list.total})`);
    for (const r of list.result) {
      const prev = seen.get(r.bookid);
      if (prev) {
        log(
          `  · 중복 bookid ${r.bookid} (${r.title}): 목록 ${prev.key}(statecd ${prev.statecd})의 행을 쓰고 ` +
            `목록 ${key}(statecd ${r.statecd})의 행은 무시`,
        );
        continue;
      }
      seen.set(r.bookid, { key, statecd: r.statecd });
      all.push(r);
    }
  }

  transaction(db, () => {
    for (const r of all) upsertRegulation(db, r, fetchedAt);
  });

  markSuperseded(db, fetchedAt);

  // 2) 별표·서식 목록: 메타데이터만. 파일은 요청 시 내려받는다.
  //
  // 전문보다 먼저 받는다. 실패하면 전문 페이지에서 별표를 보충해야 하므로
  // 어떤 규정의 전문을 받을지가 이 결과에 달려 있다.
  //
  // 목록 조회가 실패해도 규정 갱신분은 배포한다. 복원한 이전 DB의 별표 메타는
  // 그대로 남는다. 2026-12 원본의 getData2.jsp가 HTTP 500을 계속 돌려주면서
  // (원본 웹 화면의 서식정보 메뉴도 같은 오류) 이 한 단계 때문에 규정 개정까지
  // 배포되지 못한 일이 있었다. 처음부터 수집하는 경우에는 남은 메타가 없어
  // verifyDb의 하한에서 걸린다.
  let forms: Awaited<ReturnType<typeof fetchFormList>> = { total: '0', result: [] };
  let formsOk = true;
  try {
    forms = await fetchFormList(fetcher);
    log(`별표·서식 메타 ${forms.result.length}건 (total=${forms.total})`);
  } catch (err) {
    if (err instanceof CrawlAbort) throw err;
    formsOk = false;
    log(`! 별표·서식 목록 실패. 이전 메타를 유지하고 전문 페이지에서 보충합니다: ${String(err)}`);
    // GitHub Actions에서 실행 요약에 경고로 표시된다.
    if (process.env.GITHUB_ACTIONS) {
      console.log(
        `::warning title=별표 목록 실패::별표 목록 API가 실패해 전문 페이지의 첨부 목록으로 보충했습니다.`,
      );
    }
  }

  if (formsOk) {
    const insForm = db.prepare(
      `INSERT INTO forms (serverfile, bookid, pcfilename, title, bookcode, bookcd, filecd,
         revcd, revcha, statecd, promuldt, startdt, ordsort)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(serverfile) DO UPDATE SET
         pcfilename=excluded.pcfilename, title=excluded.title, statecd=excluded.statecd,
         promuldt=excluded.promuldt, startdt=excluded.startdt, ordsort=excluded.ordsort`,
    );
    const knownBook = db.prepare(`SELECT 1 AS ok FROM regulations WHERE bookid = ?`);

    transaction(db, () => {
      for (const f of forms.result) {
        insForm.run(
          f.serverfile,
          // 목록에 없는 규정을 참조하면 FK 제약에 걸리므로 끊어 둔다.
          knownBook.get(f.bookid) ? f.bookid : null,
          f.pcfilename,
          f.title ?? null,
          f.bookcode ?? null,
          f.bookcd ?? null,
          f.filecd ?? null,
          f.revcd ?? null,
          num(f.revcha),
          f.statecd ?? null,
          f.promuldt ?? null,
          f.startdt ?? null,
          num(f.ordsort),
        );
      }
    });
  }

  // 3) 전문: 개정판이 바뀐 것만 받는다.
  //
  // 별표 목록이 실패했으면, 목록을 마지막으로 받은 뒤 공포된 현행 규정 중 아직
  // 전문에서 별표를 보충하지 않은 것도 한 번 받는다. 그 사이의 개정으로 새로
  // 붙은 별표가 빠지지 않게 하기 위함이다. form_sources에 기록해 반복하지 않는다.
  const changed = all.filter((r) => needsText(db, r));
  let backfill: RegulationRow[] = [];
  if (!formsOk) {
    const listedAt =
      (db.prepare(`SELECT value FROM meta WHERE key = 'forms_listed_at'`).get() as
        | { value: string }
        | undefined)?.value ?? FORMS_LISTED_FALLBACK;
    const since = listedAt.slice(0, 10);
    const parsed = db.prepare(`SELECT 1 AS ok FROM form_sources WHERE bookid = ?`);
    const changedIds = new Set(changed.map((r) => r.bookid));
    backfill = all.filter(
      (r) =>
        r.statecd === '5000' &&
        !changedIds.has(r.bookid) &&
        (r.promuldt ?? '') >= since &&
        !parsed.get(r.bookid),
    );
    if (backfill.length > 0) {
      log(`별표 보충을 위해 ${since} 이후 공포된 규정 ${backfill.length}건의 전문을 다시 받습니다`);
    }
  }
  const targets = [...changed, ...backfill];
  log(`전문 수집 대상 ${targets.length}건 (전체 ${all.length}건)`);

  let done = 0;
  let formsAdded = 0;
  for (const r of targets) {
    try {
      const html =
        r.noformyn === 'Y'
          ? await fetchNoFormText(fetcher, r.bookid)
          : await fetchRegulationText(fetcher, r.bookid);

      await ensureSession(fetcher, html);

      let n = 0;
      let added = 0;
      transaction(db, () => {
        n = replaceArticles(db, r.bookid, r.title, html);
        if (!formsOk) added = addFormsFromText(db, r, html, fetchedAt);
      });
      formsAdded += added;
      done++;
      log(
        `  [${done}/${targets.length}] ${r.title} (조문 ${n}` +
          `${added > 0 ? `, 새 별표 ${added}` : ''})`,
      );
    } catch (err) {
      if (err instanceof CrawlAbort) throw err;
      // 개별 실패는 건너뛴다. 다음 실행에서 다시 대상이 된다.
      log(`  ! 실패: ${r.title} (${r.bookid}): ${String(err)}`);
    }
  }
  if (!formsOk) log(`전문 페이지에서 보충한 새 별표 ${formsAdded}건`);

  const meta = db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  meta.run('schema_version', SCHEMA_VERSION);
  meta.run('crawler_version', CRAWLER_VERSION);
  meta.run('built_at', new Date().toISOString());
  meta.run('source_url', 'https://rule.smu.ac.kr');
  meta.run('regulation_count', String(all.length));
  // 원본 목록에는 같은 serverfile이 여러 번 나와 표에 병합된다. 실제 건수를 기록한다.
  meta.run(
    'form_count',
    String((db.prepare('SELECT COUNT(*) AS n FROM forms').get() as { n: number }).n),
  );
  if (formsOk) meta.run('forms_listed_at', new Date().toISOString());
  meta.run('superseded_count', String(countSuperseded(db)));

  log(`완료. 요청 ${fetcher.stats.requests}회, DB: ${DB_PATH}`);
  db.close();
}

main().catch((err) => {
  if (err instanceof CrawlAbort) {
    log(`중단: ${err.message}`);
    process.exit(2);
  }
  log(`오류: ${err?.stack ?? String(err)}`);
  process.exit(1);
});
