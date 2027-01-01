// Talks to `orch serve`: terminal sessions and the saved board (T-011), and
// the task board, read-only (T-014).

import type { Brain } from './brain'
import { markSent, noteSent } from './output'
import { L } from './i18n'

export type SessionStatus = 'running' | 'idle' | 'exited'

export type SessionInfo = {
  id: string
  agent: string
  pid: number | null
  status: SessionStatus
  exit_code: number | null
  started_ms: number
  quiet_ms: number
  /** Started with the agent's flag for running without asking. Older servers omit it. */
  yolo?: boolean
  /** Started to continue the agent's last conversation. Older servers omit it. */
  resumed?: boolean
  /** A GitHub terminal (D-022): on its owner's own computer, with their GitHub sign-in. Omitted when not. */
  github?: boolean
  /**
   * Whether its CLI has the board tools: it has talked to `/mcp` since it
   * started (`waiting`: just started; `off`: the server has no `/mcp`). S-46.
   * Older servers omit it.
   */
  tools?: 'yes' | 'waiting' | 'no' | 'off'
  /** Server mode: member who owns this session, its runner id, host, and whether the runner is online. */
  owner?: string
  runner?: string
  host?: string
  online?: boolean
}

export type Role = 'root' | 'admin' | 'member'

export type MeInfo = {
  mode: 'local' | 'server'
  name: string
  display: string
  role: Role
  admin_until?: number | null
  /** The server's version (`0.1.2`): a member's runner older than it is told to update (D-021). */
  version?: string
}

export type RunnerInfo = {
  id: string
  host: string
  os: string
  agents: string[]
  /** Who else may open terminals on it (D-020): names, or `*` for the whole team. */
  helper_for?: string[]
  /** The member's home folder there, where clones go (T-167). */
  home?: string
  /** What it can do beyond the first protocol: `clone` (T-167). */
  features?: string[]
  /** Its version (`0.1.2`), if it said one (T-180). */
  version?: string | null
}

/** What `POST /api/clone` answers (T-167). */
export type CloneResult = { path: string; cloned: boolean }

/** A file changed and not committed in a card's folder (T-171). */
export type ChangedFile = {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict'
  staged: boolean
  added: number | null
  removed: number | null
}

/** One entry of the audit log (D-021, T-189). What a person typed is never in it. */
export type AuditEntry = {
  at_ms: number
  who: string
  agent?: string
  terminal: string
  card?: string
  owner: string
  /** keys, input, message, signal, close, grants or quiet. */
  kind: string
  bytes?: number
  resizes?: number
  text?: string
  detail?: unknown
  /** Typing still being gathered into this minute's entry. */
  open?: boolean
}

export type AuditLog = {
  day: string
  entries: AuditEntry[]
  days: string[]
}

/** What a card's terminal changed in its folder, read by its runner (T-171). */
export type CardChanges = {
  path: string
  branch: string | null
  head: string | null
  base: { name: string; ahead: number; behind: number } | null
  files: ChangedFile[]
  files_truncated: boolean
  commits: { hash: string; subject: string; author: string; at_ms: number }[]
  commits_own: boolean
  /** Files its own commits changed since the base (T-188); an older runner says none. */
  branch_files?: string[]
  branch_files_truncated?: boolean
  /** `owner/name` of its origin remote. */
  repo?: string | null
  /** Its files that other agent cards of its workspace change too (D-021, T-188). */
  overlaps?: { path: string; others: { card: string; owner: string | null }[] }[]
}

/** Which clone a repo card shows (D-024): a workspace, its repo (empty: its project), and which of the person's computers (T-199). */
export type RepoPlace = { tab: string; repo: string; runner?: string }

/** The git state of the viewer's own clone, for a repo card (D-024, T-196): a card's changes plus its last commits. */
export type RepoStatus = CardChanges & { recent?: { hash: string; subject: string; author: string; at_ms: number }[]; runner?: string }

/** `&tab=…&repo=…` for the Files API when it reads a repo card's clone. */
const placeQuery = (at?: RepoPlace) =>
  at ? `&tab=${encodeURIComponent(at.tab)}&repo=${encodeURIComponent(at.repo)}${at.runner ? `&runner=${encodeURIComponent(at.runner)}` : ''}` : ''

export type MemberInfo = {
  name: string
  display: string
  role: Role
  admin_until: number | null
  online: boolean
  runners: RunnerInfo[]
}

export type CreatedMember = { name: string; token: string }

export type DirEntry = { name: string; path: string; git: boolean }
export type DirListing = { path: string; parent: string | null; dirs: DirEntry[]; truncated?: boolean }

export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'done' | 'cancelled'

/** A task's frontmatter, as `GET /api/tasks` gives it (T-014). */
export type TaskMeta = {
  id: string
  title: string
  status: TaskStatus
  role: string
  owner: string | null
  claimed_by: string | null
  files: string[]
  depends_on: string[]
  phase: number | null
  created: string
  updated: string
  tags: string[]
  /** The board workspace (tab id) it belongs to; none: any (T-048). */
  workspace?: string | null
  /** The agent that checked the work in review, where root or an admin has the last word (D-021). */
  reviewed_by?: string | null
}

/** `off`: the server has no task folder (older servers answer 404 instead). */
export type TaskList = { tasks: TaskMeta[]; problems: string[]; off?: boolean }

/** One task with its whole file. */
export type TaskText = TaskMeta & { text: string }

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function call<T>(method: string, path: string, body?: unknown, keepalive = false, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method,
    keepalive,
    signal,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const text = (await response.text()).trim()
    throw new ApiError(response.status, text || `${method} ${path}: ${response.status}`)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

/** Usage of the CLIs from their own logs (`/api/usage`, T-067): numbers only. */
export type UsageTokens = { input: number; output: number; cache_read: number; cache_write: number; messages: number }
export type UsageHour = UsageTokens & { h: number }
export type UsageLimit = { used_percent: number; window_minutes?: number; resets_ms?: number }
export type UsageAgent = {
  agent: 'claude' | 'codex' | 'agy' | 'opencode'
  /** Whether the log gives tokens; agy's gives prompts only. */
  tokens: boolean
  found: boolean
  hours: UsageHour[]
  /** Claude's current five-hour block (an estimate from the log). */
  window?: { started_ms: number; resets_ms: number; tokens: UsageTokens }
  /** Codex's limits as its last log event gave them. */
  limits?: { primary: UsageLimit | null; secondary: UsageLimit | null; plan?: string; seen_ms: number }
}
export type UsageReport = { since_ms: number; now_ms: number; agents: UsageAgent[] }

/** A repo the board works on (`/api/projects`, T-066). */
export type ProjectInfo = { path: string; name: string; home?: boolean; opened_ms?: number }
export type ProjectListing = { current: ProjectInfo | null; projects: ProjectInfo[] }

let boardProject: string | null = null
/** The project this page's board belongs to. Saves name it, so a page left
 * open after another project was opened cannot write over that one's board. */
export function setBoardProject(path: string | null) {
  boardProject = path
}

/** What a prompt is for (`POST /api/prompt`, T-218). */
export type PromptKind = 'general' | 'code' | 'bug' | 'research' | 'design'

/** A job by the clock (`/api/cron`, T-219): five cron fields, local time. */
export type CronSpec = { name: string; schedule: string; action: 'main' | 'shell'; text: string; workspace: string; enabled: boolean }
export type CronOutcome = 'ok' | 'failed' | 'timeout' | 'stopped' | 'no_main' | 'asking'
export type CronJob = CronSpec & {
  id: string
  /** The project it was made in. */
  folder: string
  running: boolean
  next_ms?: number
  last?: { at_ms: number; outcome: CronOutcome; code?: number; output?: string }
}

/** A loop on a console (`/api/loops`, T-054): the server types `text` again and again. */
export type LoopTrigger = { kind: 'every'; secs: number } | { kind: 'idle' } | { kind: 'output'; text: string }
export type LoopSpec = { session: string; text: string; trigger: LoopTrigger; goal?: string; max_runs?: number; max_secs?: number }
export type LoopInfo = LoopSpec & {
  id: string
  runs: number
  state: 'running' | 'done' | 'stopped'
  /** How it ended: goal, runs, time, ended (the console), stopped. */
  reason?: string
  started_ms: number
  last_run_ms?: number
}

/** A Markdown note of the vault (`/api/docs`, T-052). */
export type DocNote = { path: string; size: number; readonly?: boolean }
export type DocList = { notes: DocNote[]; truncated?: boolean; off?: boolean }
/** A workspace's shared note (T-168) and one of its entries. */
export type NoteInfo = { title: string; file: string; updated_ms: number; entries: number }
export type NoteEntry = { note: string; at: string; author: string; text: string }
export type NotesList = { workspace: string; notes: NoteInfo[]; entries: NoteEntry[] }
export type NotesGraph = { workspace: string } & Brain
export type DocText = { path: string; text: string; version: string; readonly?: boolean }

export type FsEntry = { name: string; dir: boolean; size?: number; secret?: boolean }
export type FsListing = { path: string; entries: FsEntry[]; truncated: boolean }
export type FsText = { path: string; size: number; text: string; truncated: boolean; binary: boolean }

/** A board tool an agent called, for this page to carry out (`orch-server` `desk.rs`). */
export type DeskAsk = {
  id: number
  tool: string
  /** The calling agent's name, from its token. */
  agent: string
  /** Its terminal session, if its client said (`X-Pitwall-Session`). */
  session: string | null
  args: Record<string, unknown>
}

/** A repo as the GitHub panel shows it (D-023): only these fields leave the person's computer. */
export type GithubRepo = {
  full_name: string | null
  private: boolean
  archived: boolean
  fork: boolean
  description: string | null
  default_branch: string | null
  pushed_at: string | null
  html_url: string | null
}
export type GithubRepos = {
  login: string | null
  name: string | null
  repos: GithubRepo[]
  missing: string[]
  /** Nobody is signed in to `gh` on the person's computer (D-025). */
  signed_out?: boolean
  /** That computer has no `gh`; `os` says which kind it is. */
  no_gh?: boolean
  os?: string
}
/** A sign-in to GitHub under way on the person's computer (D-025). */
export type GithubLogin = { state: 'idle' | 'waiting' | 'done' | 'failed'; code?: string | null; url?: string; error?: string }
export type GithubCommit = { sha: string; message: string; author: string; date: string | null; html_url: string | null }
export type GithubPull = { number: number | null; title: string | null; author: string | null; branch: string | null; draft: boolean; updated_at: string | null; html_url: string | null }
export type GithubRun = { name: string | null; status: string | null; conclusion: string | null; branch: string | null; event: string | null; created_at: string | null; html_url: string | null }
/** One repo with its last commits, open pull requests and CI runs; `missing`: the lists GitHub did not give. */
export type GithubRepoDetail = { repo: GithubRepo; commits: GithubCommit[]; pulls: GithubPull[]; runs: GithubRun[]; missing: string[] }

export const api = {
  me: () => call<MeInfo>('GET', '/api/me'),
  login: (token: string) => call<{ name: string; display: string; role: Role }>('POST', '/api/login', { token }),
  logout: () => call<void>('POST', '/api/logout'),
  members: () => call<MemberInfo[]>('GET', '/api/members'),
  /** Who wrote to someone else's terminal on `day` (UTC); root and admins (T-189). */
  audit: (day: string) => call<AuditLog>('GET', `/api/audit?day=${encodeURIComponent(day)}`),
  addMember: (name: string, display: string) => call<CreatedMember>('POST', '/api/members', { name, display }),
  /** The GitHub panel (D-023, D-025): the repos the person watches, their repos, one repo; and signing in. */
  github: () => call<{ watch: string[] }>('GET', '/api/github'),
  githubWatch: (watch: string[]) => call<{ watch: string[] }>('PUT', '/api/github/watch', { watch }),
  githubLogin: () => call<GithubLogin>('POST', '/api/github/login'),
  githubLoginState: () => call<GithubLogin>('GET', '/api/github/login'),
  githubRepos: () => call<GithubRepos>('GET', '/api/github/repos'),
  githubRepo: (name: string) => call<GithubRepoDetail>('GET', `/api/github/repo?name=${encodeURIComponent(name)}`),
  /** The person's runner clones a workspace's repo into `path`, under their home (T-167). */
  clone: (repo: string, path: string, branch?: string, runner?: string) =>
    call<CloneResult>('POST', '/api/clone', { repo, path, ...(branch ? { branch } : {}), ...(runner ? { runner } : {}) }),
  /** Opens runner `owner/host` to others as a helper computer (D-020); an empty list closes it. */
  setHelper: (id: string, who: string[]) => {
    const [owner, host] = id.split('/')
    return call<void>('PUT', `/api/runners/${encodeURIComponent(owner)}/${encodeURIComponent(host)}/helper`, { for: who })
  },
  rotateMemberToken: (name: string) => call<CreatedMember>('POST', `/api/members/${encodeURIComponent(name)}/token`),
  setMemberAdmin: (name: string, minutes: number | null) => call<void>('POST', `/api/members/${encodeURIComponent(name)}/admin`, { minutes }),
  deleteMember: (name: string) => call<void>('DELETE', `/api/members/${encodeURIComponent(name)}`),
  fsDirs: (path = '', runner?: string) =>
    call<DirListing>('GET', `/api/fs/dirs?path=${encodeURIComponent(path)}${runner ? `&runner=${encodeURIComponent(runner)}` : ''}`),
  sessions: () => call<SessionInfo[]>('GET', '/api/sessions'),
  start: (
    agent: string,
    cols: number,
    rows: number,
    { yolo = false, resume = false, runner, worktree, name, cwd, github }: { yolo?: boolean; resume?: boolean; runner?: string; worktree?: boolean; name?: string; cwd?: string; github?: boolean } = {},
  ) =>
    call<SessionInfo>('POST', '/api/sessions', {
      agent,
      cols,
      rows,
      ...(yolo ? { yolo } : {}),
      ...(resume ? { resume } : {}),
      ...(runner ? { runner } : {}),
      ...(cwd ? { cwd } : {}),
      ...(worktree !== undefined ? { worktree } : {}),
      ...(name ? { name } : {}),
      ...(github ? { github } : {}),
    }),
  close: (id: string) => call<void>('DELETE', `/api/sessions/${encodeURIComponent(id)}`),
  /**
   * `from`: the agent session a message comes from (`send_message`), so a workspace mate's wired agent takes it (D-019).
   * `queue`: typed for the board, not by the person. With either, the server types it once nobody types there
   * and answers `{queued}` (its place) while it waits (T-186).
   */
  input: (id: string, text: string, enter = true, from?: string, queue = false) => {
    // What comes after this line is its answer (the output viewer, T-075).
    if (text || enter) markSent(id, !text)
    noteSent(id, text)
    return call<{ queued: number } | undefined>('POST', `/api/sessions/${encodeURIComponent(id)}/input`, {
      text,
      enter,
      ...(from ? { from } : {}),
      ...(queue ? { queue: true } : {}),
    })
  },
  signal: (id: string, signal: 'INT' | 'STOP' | 'CONT') =>
    call<void>('POST', `/api/sessions/${encodeURIComponent(id)}/signal`, { signal }),
  /** The board and its version (`ETag`), sent back when saving (T-083). */
  board: async (): Promise<{ board: unknown; version: string | null }> => {
    const response = await fetch('/api/board')
    if (!response.ok) throw new ApiError(response.status, (await response.text()).trim() || `GET /api/board: ${response.status}`)
    return { board: await response.json(), version: response.headers.get('etag') }
  },
  /**
   * The board if it is no longer at `version`, else null: the server answers
   * `If-None-Match` with 304 while nothing this page sees has changed (T-157).
   */
  boardSince: async (version: string): Promise<{ board: unknown; version: string | null } | null> => {
    const response = await fetch('/api/board', { cache: 'no-store', headers: { 'if-none-match': version } })
    if (response.status === 304) return null
    if (!response.ok) throw new ApiError(response.status, (await response.text()).trim() || `GET /api/board: ${response.status}`)
    const now = response.headers.get('etag')
    if (now === version) return null
    return { board: await response.json(), version: now }
  },
  /** A folder of the project, relative to where `orch serve` runs; `at`: of a repo card's clone instead (D-024). */
  fsList: (path: string, at?: RepoPlace) => call<FsListing>('GET', `/api/fs/list?path=${encodeURIComponent(path)}${placeQuery(at)}`),
  /** The start of a project file as text; secrets are refused (403). `at`: from a repo card's clone (D-024). */
  fsRead: (path: string, at?: RepoPlace) => call<FsText>('GET', `/api/fs/read?path=${encodeURIComponent(path)}${placeQuery(at)}`),
  /** The git state of the viewer's own clone of a workspace's repo (D-024): 404 without a folder, 409 with an old runner. */
  repoStatus: (at: RepoPlace, fresh = false) => call<RepoStatus>('GET', `/api/repo/status?${placeQuery(at).slice(1)}${fresh ? '&fresh=true' : ''}`),
  /** Turns a rough idea into a professional prompt with the person's own `claude` (T-218); aborting ends it. */
  writePrompt: (text: string, kind: PromptKind, signal?: AbortSignal) => call<{ prompt: string }>('POST', '/api/prompt', { text, kind }, false, signal),
  /** The cron jobs of every project; `broken`: why cron.json cannot be read. */
  cron: () => call<{ jobs: CronJob[]; broken: string | null; folder: string }>('GET', '/api/cron'),
  cronNext: (schedule: string) => call<{ next_ms: number[] }>('GET', `/api/cron/next?schedule=${encodeURIComponent(schedule)}`),
  addCron: (spec: CronSpec) => call<CronJob>('POST', '/api/cron', spec),
  editCron: (id: string, spec: CronSpec) => call<CronJob>('PUT', `/api/cron/${encodeURIComponent(id)}`, spec),
  removeCron: (id: string) => call<void>('DELETE', `/api/cron/${encodeURIComponent(id)}`),
  runCron: async (id: string): Promise<void> => {
    // 202 without a body: `call` would read it as JSON.
    const response = await fetch(`/api/cron/${encodeURIComponent(id)}/run`, { method: 'POST' })
    if (!response.ok) throw new ApiError(response.status, (await response.text()).trim() || `POST /api/cron: ${response.status}`)
  },
  stopCron: (id: string) => call<void>('DELETE', `/api/cron/${encodeURIComponent(id)}/run`),
  loops: () => call<{ loops: LoopInfo[] }>('GET', '/api/loops'),
  startLoop: (spec: LoopSpec) => call<LoopInfo>('POST', '/api/loops', spec),
  stopLoop: (id: string) => call<void>('DELETE', `/api/loops/${encodeURIComponent(id)}`),
  /** The vault's notes; the folders the server keeps are read-only. */
  docs: () => call<DocList>('GET', '/api/docs'),
  note: (path: string) => call<DocText>('GET', `/api/docs/note?path=${encodeURIComponent(path)}`),
  /** Saves a note if it is still at `version` (409 otherwise); returns the new version. */
  saveNote: (path: string, text: string, version: string) => call<{ path: string; version: string }>('PUT', '/api/docs/note', { path, text, version }),
  /** A workspace's shared notes and their latest entries, or those holding `query`. */
  notes: (workspace: string, query?: string) =>
    call<NotesList>('GET', `/api/notes?workspace=${encodeURIComponent(workspace)}${query ? `&query=${encodeURIComponent(query)}` : ''}`),
  /** Adds an entry under my name to a workspace's note, making it if new. */
  /** A workspace's brain (T-205): its notes, the tasks they name, who wrote them, and the lines between. */
  notesGraph: (workspace: string) => call<NotesGraph>('GET', `/api/notes/graph?workspace=${encodeURIComponent(workspace)}`),
  addNote: (workspace: string, title: string, text: string) => call<{ workspace: string; file: string }>('POST', '/api/notes', { workspace, title, text }),
  /** Keeps an image beside the board; returns the path its `file` node gives. */
  uploadImage: async (image: Blob): Promise<{ file: string }> => {
    const response = await fetch('/api/files', { method: 'POST', body: image })
    if (!response.ok) throw new ApiError(response.status, (await response.text()).trim() || `POST /api/files: ${response.status}`)
    return (await response.json()) as { file: string }
  },
  /**
   * Saves the board over `version` (412 if another tab saved since; none:
   * over whatever is there). Answers the new version.
   */
  saveBoard: async (board: unknown, keepalive = false, version: string | null = null): Promise<string | null> => {
    const path = boardProject ? `/api/board?project=${encodeURIComponent(boardProject)}` : '/api/board'
    const response = await fetch(path, {
      method: 'PUT',
      keepalive,
      headers: { 'content-type': 'application/json', ...(version ? { 'if-match': version } : {}) },
      body: JSON.stringify(board),
    })
    if (!response.ok) throw new ApiError(response.status, (await response.text()).trim() || `PUT ${path}: ${response.status}`)
    return response.headers.get('etag')
  },
  projects: () => call<ProjectListing>('GET', '/api/projects'),
  /** The bottom of a terminal's screen as text (T-068). */
  /** What the card's terminal changed in its folder (T-171). */
  changes: (id: string) => call<CardChanges>('GET', `/api/sessions/${encodeURIComponent(id)}/changes`),
  screen: (id: string, lines = 12) => call<{ id: string; text: string }>('GET', `/api/sessions/${encodeURIComponent(id)}/screen?lines=${lines}`),
  usage: (days = 14) => call<UsageReport>('GET', `/api/usage?days=${days}`),
  openProject: (path: string) => call<ProjectInfo>('POST', '/api/projects/open', { path }),
  /** Takes a project off the list and ends the terminals on its board. */
  closeProject: (path: string) => call<{ ended: number; current: ProjectInfo }>('DELETE', `/api/projects?path=${encodeURIComponent(path)}&end=true`),
  tasks: () => call<TaskList>('GET', '/api/tasks'),
  task: (id: string) => call<TaskText>('GET', `/api/tasks/${encodeURIComponent(id)}`),
  /** The person at the board approves a task in review, or sends it back with a reason. */
  review: (id: string, verdict: { verdict: 'approve'; note?: string } | { verdict: 'reject'; reason: string }) =>
    call<TaskText>('POST', `/api/tasks/${encodeURIComponent(id)}/review`, verdict),
  /** The person cancels a task not done yet, with the reason (D-021). */
  cancelTask: (id: string, reason: string) => call<TaskText>('POST', `/api/tasks/${encodeURIComponent(id)}/cancel`, { reason }),
  /** Board tools agents called; waits up to 20 s for one. */
  desk: (signal?: AbortSignal) => call<{ asks: DeskAsk[] }>('GET', '/api/desk', undefined, false, signal),
  deskAnswer: (id: number, ok: boolean, text: string) => call<void>('POST', `/api/desk/${id}`, { ok, text }),
}

export function sessionSocketUrl(id: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${window.location.host}/ws/term?session=${encodeURIComponent(id)}`
}

/** Readable text for an error from `api`. */
export function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof TypeError) return L('Serverə qoşulmaq olmur', 'Cannot reach the server')
  return error instanceof Error ? error.message : String(error)
}
