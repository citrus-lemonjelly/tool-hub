// The rules of the task list, in one place: what has the owner's go, what waits for an answer, which group a task is in, and how the
// notebook and the change logs are read. Used by the app (index.html) and by the agent's own script (tools/agent.mjs), so the two never disagree.
// This file is public with the app: no names, no repository, no data in it.
const DAY = 864e5;
export const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const has = (t, l) => t.labels.some(x => (x.name || x) === l);
// The owner and the agent write from the same GitHub account, so whatever the agent writes carries MARK; an owner's comment without it is the owner's.
// Other people's comments never count. After his go, any comment of his that is not the answer to a question (or is a question itself, or starts
// with no / not) puts the task back to him: no guessing at what he meant. Hold, stop, wait … at the start of a comment parks it quietly.
export const MARK = '<!-- agent -->', TAG = /<!-- order (\S+) -->\s*$/;
const GO = /^\s*(yes,?\s+)?(please\s+)?(go|go ahead|go for it|build it)\s*[.!]*\s*$/i, HOLD = /^\s*(please\s+)?(hold|stop|wait|cancel|pause)\b/i, UNSURE = /\?|^\s*(no|not|nope|don['’]?t)\b/i;
export function state(t, owner) {
  let go = has(t, 'go'), held = '', unsure = '', answer = '', question = '', open = has(t, 'needs you');
  for (const c of t.comments || []) {
    if (!c.author || c.author.login !== owner) continue;
    const x = { body: c.body.replace(TAG, '') };
    if (x.body.includes(MARK)) { question = x.body; open = true; continue; }
    if (GO.test(x.body)) { go = true; held = unsure = ''; }
    else if (HOLD.test(x.body)) held = x.body;
    else if (open && !UNSURE.test(x.body)) answer = x.body;
    else if (go) unsure = x.body;
    open = false;
  }
  return { go: go && !held && !unsure && !open, held, unsure, asked: open, question, answer };
}
const stageOf = t => { const m = /^Stage (\d+)/.exec((t.milestone && t.milestone.title) || ''); return m ? +m[1] : 99; };
export const part = (t, h) => ((new RegExp('(?:^|\\n)### ' + h + '\\s+([\\s\\S]*?)(?=\\n### |\\n<!--|$)').exec((t.body || '').replace(/\r/g, '')) || [])[1] || '').trim();
const sugOf = t => (has(t, 'suggestion') || has(t, 'refinement')) && (t.body || '').includes(MARK) ? { kind: has(t, 'refinement') ? 'refinement' : 'suggestion', gain: part(t, 'Gain').toLowerCase(), size: part(t, 'Size').toLowerCase(), freeze: /^outside/i.test(part(t, 'Freeze')), why: part(t, 'Why') } : null;
export const toolOf = t => ((/^### Tool\s+(.+)$/m.exec(t.body || '') || [])[1] || '').trim();

// every open task into one group. Only a task written by the repo's owner is ever built; anyone else's waits for him.
export function sort(d) {
  const b = { needs: [], suggest: [], talk: [], reviews: [], building: [], next: [], roadmap: [], ideas: [], merged: d.merged, stages: d.stages, tools: d.tools, now: d.now, url: d.url };
  const prFor = new Map(), busy = new Set();
  for (const p of d.prs) { for (const i of p.closingIssuesReferences || []) prFor.set(i.number, p); const m = /^claude\/task-(\d+)-/.exec(p.headRefName || ''); if (m) prFor.set(+m[1], p); }
  for (const p of d.prs) b.needs.push({ kind: p.isDraft ? 'draft' : 'review', n: p.number, title: p.title, url: p.url, at: p.updatedAt, note: firstLine(p.body), ref: p.headRefName || '' });
  for (const t of d.issues) {
    if (has(t, 'anvil')) continue;   // the notebook, never a task
    const x = { n: t.number, title: t.title, url: t.url, at: t.updatedAt, tool: toolOf(t), fix: has(t, 'fix'), polish: has(t, 'refinement'), sug: sugOf(t), stage: stageOf(t), ms: (t.milestone && t.milestone.title) || '' };
    const s = state(t, d.owner), own = t.author && t.author.login === d.owner;
    if (own && (prFor.has(t.number) || (has(t, 'building') && !s.held)) && x.tool && x.tool !== 'Something else') busy.add(x.tool);
    if (!own) b.needs.push({ ...x, kind: 'outside', note: 'Written by someone else. Nothing is built from it unless you write the task yourself.' });
    else if (has(t, 'question')) b.talk.push({ ...x, ...talk(t, d.owner) });
    else if (has(t, 'review')) b.reviews.push(x);
    else if (s.asked) b.needs.push({ ...x, kind: 'ask', note: firstLine(s.question) });
    else if (prFor.has(t.number)) { const p = b.needs.find(y => y.n === prFor.get(t.number).number); if (p) { p.ms = x.ms; p.tool = x.tool; } }   // its pull request is already listed
    else if (s.held) (x.ms ? b.roadmap : b.ideas).push({ ...x, held: firstLine(s.held) });
    else if (s.unsure) b.needs.push({ ...x, kind: 'unsure', note: 'You wrote: “' + firstLine(s.unsure) + '” Comment go to build it, or hold.' });
    else if (has(t, 'building') && !has(t, 'needs you')) b.building.push({ ...x, stalled: d.now - Date.parse(t.updatedAt) > 2 * DAY });
    else if (s.go) b.next.push({ ...x, ...(s.answer ? { answer: s.answer } : {}) });
    else (x.sug ? b.suggest : x.ms ? b.roadmap : b.ideas).push(x);
  }
  b.tools = (d.tools || []).map(t => { const m = d.issues.filter(i => toolOf(i) === t.name); return { ...t, open: m.length, fixes: m.filter(i => has(i, 'fix')).length }; });
  for (const x of b.next) if (busy.has(x.tool)) x.waits = true;   // one change to a tool at a time, or two would carry the same version
  b.next.sort((p, q) => q.fix - p.fix || p.stage - q.stage || p.n - q.n);
  b.roadmap.sort((p, q) => p.stage - q.stage || p.ms.localeCompare(q.ms) || p.n - q.n);
  const G = ['big', 'medium', 'small']; b.suggest.sort((p, q) => G.indexOf(p.sug.gain) - G.indexOf(q.sug.gain) || p.n - q.n);
  b.talk.sort((p, q) => Date.parse(q.at) - Date.parse(p.at));
  b.needs.sort((p, q) => Date.parse(p.at) - Date.parse(q.at));
  return b;
}
// the first line that says something: headings (# or a line all in bold) are passed over
export const cut = (s, n) => s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + ' …' : s;
export const firstLine = s => cut(String(s || '').replace(/<!--[\s\S]*?-->/g, '').split('\n').filter(l => !/^\s*(#|\*\*[^*]+\*\*:?\s*$)/.test(l)).map(l => l.replace(/^[#>*\-\s]+/, '').replace(/[*`]/g, '').trim()).find(Boolean) || '', 220);

// a question he asked and the words that followed: the task's text first, then every comment of his or the agent's
function talk(t, owner) {
  const l = [{ me: true, text: part(t, 'What') || t.title, at: t.createdAt }];
  for (const c of t.comments || []) if (c.author && c.author.login === owner) l.push({ me: !c.body.includes(MARK), text: c.body.replace(/<!--[\s\S]*?-->/g, '').trim(), at: c.createdAt });
  return { thread: l, waiting: l[l.length - 1].me };
}

// ── the notebook: one closed issue labelled "anvil". Each comment is one page of it, a name and its JSON: report · live · up · reviews/<tool> ──
export const notePage = (name, data) => '<!-- anvil:' + name + ' -->\n```json\n' + JSON.stringify(data, null, 1).replace(/```/g, "'''") + '\n```';
export function notebook(comments, owner) {
  const o = {};
  for (const c of comments || []) {
    const m = c.author && c.author.login === owner && /^<!-- anvil:([\w/-]+) -->\s*```json\s*([\s\S]*?)```\s*$/.exec((c.body || '').replace(/\r/g, ''));
    if (m) try { o[m[1]] = { id: c.id, data: JSON.parse(m[2]) }; } catch (e) { /* a page that cannot be read is left out */ }
  }
  return o;
}

// a generated CHANGELOG.md: how many versions there are and the last few, each with its first line
export function changes(md) {
  const r = [...md.replace(/\r/g, '').matchAll(/^## v([\d.]+)\s+—\s+([\d-]+)\s*\n+(?:-\s+(?:\*\*\w+\*\*\s+—\s+)?(.*))?/gm)];
  return { n: r.length, rel: r.slice(0, 5).map(x => ({ v: x[1], d: x[2], t: cut(x[3] || '', 150) })) };
}
