# smu-rule-mcp

상명대학교 규정관리시스템([rule.smu.ac.kr](https://rule.smu.ac.kr))의 규정을
AI 어시스턴트에서 찾아볼 수 있게 해 주는 **비공식** MCP 서버입니다.

규정 301건, 조문 5,196건, 별표와 서식 2,029건을 조문 단위로 검색합니다.

> **상명대학교와 관계없는 비공식 도구입니다.**
> 학교의 승인이나 후원, 인증을 받지 않았습니다. 공식 규정은
> [원문](https://rule.smu.ac.kr)에서 꼭 확인해 주세요.
> 자세한 고지는 [NOTICE.md](./NOTICE.md)에 있습니다.

```
나: 휴학은 최대 몇 년까지 돼?
AI: 학칙 제28조(휴학기간 및 복학)에 따르면 일반휴학은 1년 또는 학기 단위로…
```

## 빠른 시작

Node.js 22 이상이 필요합니다([nodejs.org](https://nodejs.org)에서 LTS 설치).
Windows, macOS, Linux 모두 명령은 같습니다.

```bash
git clone https://github.com/gsmtc01/smu-rule-mcp
cd smu-rule-mcp
npm run setup
```

`npm run setup` 한 번이면 의존성 설치, 빌드, 데이터 내려받기, 클라이언트 등록까지
끝납니다. 등록할 클라이언트는 실행 중에 고르면 됩니다. 설정 파일은 고치기 전에
자동으로 백업되고, 이미 등록된 다른 MCP 서버는 건드리지 않습니다.

```bash
npm run setup -- --client claude-desktop   # 물어보지 않고 바로 등록
npm run setup -- --print                   # 설정 JSON만 출력(직접 붙여넣기)
```

설치가 끝나면 **클라이언트를 완전히 종료했다가 다시 실행하세요.**
MCP 설정은 클라이언트가 시작할 때만 읽기 때문입니다.

## 클라이언트별 설정

이 서버는 내 PC에서 도는 로컬(stdio) 방식입니다. 클라이언트가 필요할 때마다
프로세스를 띄워 쓰기 때문에 따로 서버를 두거나 계정을 만들 필요가 없습니다.

| 클라이언트 | 지원 | 준비물 |
|---|---|---|
| Claude Desktop | 지원 | `npm run setup` |
| Claude Code | 지원 | `npm run setup` |
| Codex CLI | 지원 | `npm run setup -- --print` 후 TOML 작성 |
| Cursor / Windsurf 등 | 지원 | `npm run setup` |
| Claude 웹(claude.ai) | 미지원 | 아래 참고 |
| ChatGPT (웹, 데스크톱 앱, Work) | 미지원 | 아래 참고 |

### Claude Desktop

```bash
npm run setup -- --client claude-desktop
```

수동으로 하려면 설정 파일을 직접 고칩니다.

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "smu-rule": {
      "command": "node",
      "args": ["<저장소 경로>/dist/mcp/server.js"]
    }
  }
}
```

`command`에는 `node`의 절대경로를 넣는 편이 안전합니다(`which node` / `where node`).
GUI 앱은 셸의 PATH를 물려받지 않아 `node`를 못 찾는 경우가 있습니다.
Windows 경로의 역슬래시는 `"C:\\Users\\..."`처럼 두 번 씁니다.

### Claude Code

```bash
npm run setup -- --client claude-code
```

`~/.claude.json`의 `mcpServers`에 등록됩니다. 형식은 Claude Desktop과 같습니다.
Claude Desktop도 같이 쓴다면 한쪽에만 등록하세요. 데스크톱 앱 설정이
Claude Code 세션에도 적용돼 두 번 등록될 수 있습니다.

### Codex CLI

Codex는 TOML을 씁니다. `~/.codex/config.toml`에 추가하세요.

```toml
[mcp_servers.smu-rule]
command = "node"
args = ["<저장소 경로>/dist/mcp/server.js"]
```

경로는 `npm run setup -- --print`로 확인할 수 있습니다.

### Cursor, Windsurf 등

```bash
npm run setup -- --client cursor
```

`mcpServers` 형식을 쓰는 클라이언트라면 위의 Claude Desktop용 JSON을
그 클라이언트의 설정 파일에 그대로 넣으면 됩니다.

### ChatGPT (웹, 데스크톱 앱, Work)

지금은 쓸 수 없습니다.

ChatGPT는 데스크톱 앱까지 포함해 원격 MCP 서버(HTTPS 주소)만 지원하고,
내 PC에서 도는 로컬 stdio 서버는 지원하지 않습니다. 커넥터 개발자 모드에
등록하려면 인터넷에서 접근 가능한 주소가 필요한데, 이 프로젝트는 공용 서버를
운영하지 않습니다.

Claude 웹(claude.ai)도 같은 이유로 쓸 수 없습니다. 브라우저에서 도는
클라이언트는 내 PC의 프로그램을 실행하지 못합니다.

ChatGPT 쪽에서 로컬 MCP를 지원하는 건 Codex CLI뿐이니 그걸 쓰면 됩니다.
그 밖에는 Claude Desktop이나 Claude Code를 권합니다. 설치가 간단하고 별표
파일도 내 PC에 바로 저장됩니다.

> 참고: `PORT`를 지정하면 이 서버가 HTTP로 뜨는 모드도 있습니다. 직접
> 호스팅하려는 사람을 위한 기능이라, 공용 서버가 생기기 전까지 웹
> 클라이언트에서 쓰려면 각자 배포해야 합니다.
>
> HTTP 모드는 기본적으로 `127.0.0.1`에서만 접속을 받고, `Host` 헤더가
> `localhost:<PORT>`, `127.0.0.1:<PORT>`가 아니면 거부합니다(DNS 리바인딩 방지).
> 외부에 열려면 `SMU_HTTP_HOST`(예: `0.0.0.0`)와 `SMU_HTTP_ALLOWED_HOSTS`(공개
> 도메인)를 지정하고, 반드시 `SMU_HTTP_TOKEN`으로 토큰 인증을 켜거나 앞단에서
> 인증을 거세요. 공개 주소로 띄우면 원본 시스템에 접속하는 `download_form`도
> 같이 열립니다. HTTP 모드에서는 `output_dir`을 받지 않으며, 별표 파일은 서버
> 운영자가 정한 위치(`SMU_FORM_DIR`)에만 저장됩니다.

## 도구

| 도구 | 설명 | 원 서버 접속 |
|---|---|---|
| `search_regulation` | 조문 단위 전문검색 (FTS5) | 없음 |
| `get_regulation_text` | 규정 전문 조회 | 없음 |
| `list_regulations` | 분류별, 부서별 목록 | 없음 |
| `get_recent_amendments` | 최신 제·개정 정보 | 없음 |
| `list_repealed` | 폐지 규정 | 없음 |
| `list_forms` | 별표와 서식 메타데이터 | 없음 |
| `download_form` | 별표와 서식 HWP 내려받기 | **있음**(최초 1회) |
| `get_data_status` | 로컬 DB 수집 시점과 건수 | 없음 |

검색 결과가 규정 단위가 아니라 조문 단위로 나온다는 점이 이 도구를 쓰는 가장 큰 이유입니다.

질문은 이런 식으로 하면 됩니다.

```
휴학은 최대 몇 년까지 가능해?
학칙 제27조 보여줘
교원인사팀이 관리하는 규정 목록 뽑아줘
최근 3개월 안에 개정된 규정 알려줘
학칙 별지1 파일 받아줘
```

## 구조

수집과 질의를 나누고 둘 다 GitHub 안에서 해결하는 구조라 상시 서버가 필요 없습니다.

```
GitHub Actions (야간 크론)          사용자 기기 (stdio, 온디맨드)
  수집 → SQLite FTS 빌드     ──▶     Release에서 DB 내려받아 캐시
  → Release 애셋 업로드              · 검색/목록/전문 → 로컬 DB (원 서버 부담 0)
                                     · 별표 HWP → 필요 시에만 라이브 + 영구 캐시
```

검색, 전문, 메타데이터 조회는 로컬 DB에서 처리하므로 사용자가 늘어도 원 서버에 부담을 주지 않습니다.
원 서버에 실제로 접속하는 것은 별표 HWP를 내려받을 때뿐입니다.

## 데이터 갱신

```bash
npm run update-data
```

수집은 매일 새벽 자동으로 돌고, 결과는 Release로 올라갑니다. 최신 데이터는
위 명령으로 받으면 됩니다. 지금 가진 데이터가 언제 것인지는 `get_data_status`로 확인할 수 있습니다.

**받은 뒤에는 MCP 서버를 다시 시작해야 반영됩니다.** 서버는 기동할 때 DB를 한 번
열고 그 핸들을 계속 쓰는데, `update-data`는 파일을 통째로 바꿔치기하므로 이미 떠
있는 서버는 교체 전 파일을 계속 읽습니다. Claude Desktop이나 Cursor처럼 프로세스를
직접 띄우는 클라이언트는 클라이언트를 재시작하면 됩니다. 갱신됐는지는
`get_data_status`의 수집 시각으로 확인하세요.

### 구판 처리

원본은 규정이 개정되면 새 `bookid`를 발급하고 옛 `bookid`를 목록에서 빼지만,
삭제 신호는 주지 않습니다. 수집기는 이번 목록에 없던 행을 구판으로 표시하고
(`missing_since`), 검색과 목록, 최신 개정 조회에서는 기본으로 뺍니다. 지우지는 않으므로
`bookid`로 직접 조회하면 구판 전문도 볼 수 있고, 이때는 구판이라는 경고가 함께
나옵니다. 구판을 목록에 포함하려면 `list_regulations`에 `include_superseded`를
지정하세요. 현재 구판 건수는 `get_data_status`에 표시됩니다.

### 규정 종류 보정

원본의 `bookcd`(정관, 규정, 시행세칙, 내규)에는 잘못 분류된 항목이 있습니다. "ESG연구소 규정"과
"마이크로전공에 관한 시행세칙"이 정관으로, "상명대학교산학협력단 정관"이 규정으로
등록돼 있는 식으로, 현행 301건 가운데 9건이 어긋납니다. 일정한 규칙이 없어서 원본에
등록할 때 잘못 입력한 것으로 보입니다.

원본 값은 `bookcd`에 그대로 두고, 제목 접미사로 보정한 값을 `bookcd_norm`에 따로
둡니다. `type` 필터와 화면의 "구분" 표시는 보정값을 씁니다. 판정 근거는 제목
접미사뿐이라 "학칙", "학생 준칙", "동문회 회칙"처럼 네 종류에 없는 접미사면 원본 값을
그대로 씁니다(이 경우 원본의 오분류도 그대로 남습니다).

## 별표·서식 내려받기

원본 시스템에 접속하는 도구는 `download_form` 하나입니다. serverfile ID가 사실상 콘텐츠 주소 역할을 하므로
한 번 받은 파일은 계속 캐시해 두고, 같은 파일을 다시 요청하면 네트워크를 쓰지 않습니다.
내려받은 내용이 한글 문서 시그니처와 다르면(오류 페이지 등) 저장하지 않고 실패로 처리합니다.

캐시는 ID 이름으로 저장하지만, 사용자에게 건네는 사본은 원래 파일명을 붙여 찾기
쉬운 위치에 둡니다. 저장 위치는 `SMU_FORM_DIR` > `~/Claude` > `~/Downloads`
순으로 정해지며, 도구 호출 시 `output_dir`로 직접 지정할 수도 있습니다
(stdio 모드에서만. HTTP 모드의 호출자는 서버 저장 위치를 고를 수 없습니다).

원본 파일명은 대부분 `<별표1> (...)` 형태인데 `<`와 `>`는 Windows에서 쓸 수 없어
`[별표1] (...)`로 바꿔 저장합니다. 전체 822건을 이 규칙으로 검사합니다
(`npm run check-filenames`).

## 환경변수

| 변수 | 뜻 |
|---|---|
| `SMU_DB_PATH` | 규정 DB 경로를 직접 지정 |
| `SMU_CACHE_DIR` | 캐시 위치 (기본: `~/.cache/smu-rule-mcp`, Windows는 `%LOCALAPPDATA%`) |
| `SMU_FORM_DIR` | 내려받은 별표를 놓을 위치 |
| `SMU_DATA_URL` | 데이터 배포 URL을 직접 지정 |
| `PORT` | 지정하면 stdio 대신 HTTP 서버로 실행 (직접 호스팅용) |
| `SMU_HTTP_HOST` | HTTP 모드의 바인딩 주소 (기본: `127.0.0.1`) |
| `SMU_HTTP_ALLOWED_HOSTS` | 추가로 허용할 `Host` 헤더 값, 쉼표로 구분 (예: `rules.example.org`) |
| `SMU_HTTP_TOKEN` | 지정하면 `Authorization: Bearer <값>`이 맞는 요청만 받음 |
| `SMU_CRAWLER_DISABLED` | 수집기 킬 스위치 |

## 문제 해결

**도구가 보이지 않습니다**
클라이언트를 완전히 종료(⌘Q / 작업 표시줄에서 종료)했다가 다시 실행하세요.
설정은 시작할 때만 읽습니다.

**"규정 DB를 찾을 수 없습니다"**
`npm run update-data`를 실행하세요. 최초 1회 데이터를 받아야 합니다.

**GUI 앱에서만 서버가 뜨지 않습니다**
`command`를 `node` 대신 절대경로로 바꾸세요(`which node` / `where node`).
GUI 앱은 셸의 PATH를 물려받지 않습니다.

**`node:sqlite`를 쓸 수 없다는 오류**
Node 22.5 미만이거나 플래그가 필요한 버전입니다. Node 24 이상을 권장합니다.
`npm run setup`이 시작할 때 이 부분을 먼저 확인합니다.

**별표 파일을 받았는데 찾을 수 없습니다**
`download_form`이 알려준 경로를 확인하세요. 기본값은 `~/Downloads`입니다.
`output_dir`로 원하는 위치를 지정할 수도 있습니다.

## 수집 정책

대상 시스템은 대량의 자동 트래픽을 받도록 만들어진 곳이 아닙니다.
그래서 "정상 이용자 1명 이하"의 부하를 목표로 아래 정책을 지킵니다.
수치는 [`src/crawler/config.ts`](./src/crawler/config.ts)에 코드로 고정해 두었으니
임의로 완화하지 마십시오.

| 항목 | 값 |
|---|---|
| 동시성 | 1 (직렬 처리, 병렬 요청 금지) |
| 요청 간 지연 | 기본 2초, 전문이나 첨부처럼 무거운 요청은 3초 |
| 지연 무작위화 | 위 지연에 무작위 시간을 더함 (기본 최대 1초, 무거운 요청 최대 2초) |
| 재시도 | 5xx, 타임아웃, 네트워크 오류일 때만 3회, 대기 2초 → 4초 → 8초 |
| 429/503 | `Retry-After` 준수, 없으면 60초 대기 |
| 서킷 브레이커 | 연속 5회 실패 또는 타임아웃 누적 3회면 즉시 중단 |
| 수집 시간대 | 매일 새벽 2시부터 5시까지 (KST) |
| User-Agent | 저장소 주소를 넣은 실제 UA (스푸핑 금지) |
| 별표 파일 | **lazy**: 일괄 수집 금지, 요청 시 1건씩 받아 영구 캐시 |
| 킬 스위치 | `SMU_CRAWLER_DISABLED` 환경변수 |

요청량은 처음에 텍스트를 1회 전부 받은 뒤로는 매일 바뀐 부분만 받는 수준으로 제한합니다.
별표 파일은 정책상 한꺼번에 내려받지 않습니다.

## 데이터 파이프라인

수집은 [`.github/workflows/crawl.yml`](./.github/workflows/crawl.yml)이 매일 밤 KST 02–05시 사이에 돌립니다.
GitHub의 예약 실행은 몇 시간씩 늦게 시작되는 일이 잦아서, 23:23에 예약해 두고 02시 전에
시작하면 02시까지 기다렸다가 수집합니다. 01:41의 예비 예약은 그날 배포가 이미 끝났으면 건너뜁니다.
시간대를 놓쳐 수집기가 스스로 중단하면 실행 기록에 경고가 남습니다.

```
이전 Release 복원 → 증분 수집 → 무결성 검증 → gzip → Release(data-latest) 배포
```

- 먼저 이전 배포본을 복원합니다. 이 단계가 없으면 매번 처음부터 전부 다시 수집하게 되므로,
  증분 수집(개정판이 바뀐 규정만 전문을 다시 받음)은 이 복원을 전제로 합니다.
- 수집기가 스스로 멈춘 경우(시간대 밖, 킬 스위치, 서킷 브레이커)에는
  배포를 건너뛰고 워크플로를 실패로 처리하지 않습니다.
- [`scripts/verifyDb.mjs`](./scripts/verifyDb.mjs)가 최소 건수, 인덱스 정합성,
  직전보다 건수가 급감했는지를 확인한 다음에만 배포합니다. 일부만 성공한 결과가
  멀쩡한 데이터를 덮어쓰지 않게 하려는 장치입니다.

저장소 변수 `SMU_CRAWLER_DISABLED`를 `true`로 두면 수집이 멈춥니다(킬 스위치).

직접 돌리려면 Actions 탭에서 `crawl` → *Run workflow*를 누르면 되고,
`force` 옵션을 켜면 시간대 제한 없이 실행됩니다.

## 데이터와 라이선스

- **소스코드**: [MIT](./LICENSE)
- **규정 데이터**: 저작권은 상명대학교에 있고 MIT 라이선스가 적용되지 않습니다.
  두 라이선스가 섞이지 않도록 데이터는 저장소에 커밋하지 않고
  Release 애셋으로만 따로 배포합니다. 자세한 내용은 [NOTICE.md](./NOTICE.md)를 보세요.

## 문의

상명대학교 관계자께서 운영 방식을 바꾸거나 중지해 달라고 요청하시면
[Issues](https://github.com/gsmtc01/smu-rule-mcp/issues)로 알려 주세요. 바로 조치하겠습니다.
