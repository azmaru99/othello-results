(() => {
  'use strict';
  const app = document.getElementById('app');
  const SRC = 'https://www.othello.gr.jp/rate/rate_tournaments/';
  const PLAYER = 'https://www.othello.gr.jp/rate/rate_players/';
  const EVENTS = { '名人戦': ['期', 'オセロ名人戦'], '全日本': ['回', '全日本オセロ選手権'], '王座戦': ['期', 'オセロ王座戦'] };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const title = t => `第${t.edition}${EVENTS[t.event][0]} ${EVENTS[t.event][1]}`;
  const ymd = d => d.replace(/-/g, '.');
  const getJson = p => fetch(p).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const ls = {
    get(k) { try { return localStorage.getItem('othello-results:' + k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('othello-results:' + k, v); } catch (e) {} }
  };

  let INDEX = null, DATA = null;
  const cache = {};

  /* ---------------- すべての大会・選手（players.json は必要になったときだけ読む） ---------------- */
  // players.json  blocks: ブロック名の一覧
  //               t: [id, 日付, 大会名, 人数, 回戦数, 種類(1=メジャー, 2=予選), ブロック(blocks の位置)]
  //               p: [キー, 名前, 別表記, 地区, 段位, [[大会の位置, 順位, 勝, 敗, 分, 大会後レート], ...]]
  let ALL = null, allLoading = null, BLOCKS = [];
  function loadAll() {
    if (ALL) return Promise.resolve(ALL);
    if (!allLoading) allLoading = getJson('players.json').then(d => {
      BLOCKS = d.blocks || [];
      const T = d.t.map(([id, date, name, count, rounds, kind, b]) => ({ id, date, name, count, rounds, major: !!(kind & 1), prelim: !!(kind & 2), block: BLOCKS[b] || '', winner: null }));
      const byId = new Map(T.map(t => [t.id, t]));
      const P = d.p.map(([key, name, other, region, dan, e]) => {
        const p = { key, name, other: other ? other.split('|') : [], region, dan, e: e.map(([ti, rank, w, l, d, rate]) => ({ t: T[ti], rank, w, l, d, rate })) };
        p.search = norm(p.name) + '|' + p.other.map(norm).join('|');
        p.all = medals(p.e, () => true);
        p.major = medals(p.e, x => x.t.major);
        for (const x of p.e) if (x.rank === 1 && !x.t.winner) x.t.winner = p;
        const last = p.e[p.e.length - 1];
        const lastRated = p.e.slice().reverse().find(x => x.rate);
        p.rate = lastRated && lastRated.rate; p.rateDate = lastRated ? lastRated.t.date : ''; p.lastDate = last ? last.t.date : '';
        return p;
      });
      ALL = { T, byId, P, byKey: new Map(P.map(p => [p.key, p])) };
      return ALL;
    }).catch(e => { allLoading = null; throw e; });
    return allLoading;
  }
  // [優勝, 準優勝, 3位, 出場] 予選は入賞に数えない
  function medals(e, ok) {
    const m = [0, 0, 0, 0];
    for (const x of e) {
      if (!ok(x)) continue;
      m[3]++;
      if (!x.t.prelim && x.rank >= 1 && x.rank <= 3) m[x.rank - 1]++;
    }
    return m;
  }
  const blockLabel = b => !b ? 'ブロック不明' : b === '全国' ? '全国大会' : b + 'ブロック';
  function blockMedals(p, b) {
    p.bm = p.bm || {};
    return p.bm[b] || (p.bm[b] = medals(p.e, x => x.t.block === b));
  }
  // 選手ページ：ブロックごとの出場・入賞・勝敗
  function blockTable(p) {
    const rows = BLOCKS.map(b => {
      const e = p.e.filter(x => x.t.block === b);
      if (!e.length) return '';
      const m = blockMedals(p, b);
      const w = e.reduce((s, x) => s + x.w, 0), l = e.reduce((s, x) => s + x.l, 0), d = e.reduce((s, x) => s + x.d, 0);
      const rate = w + l + d ? Math.round((w + d / 2) / (w + l + d) * 1000) / 10 : null;
      return `<tr data-block="${esc(b)}" tabindex="0" role="button" aria-pressed="false">
        <td>${esc(b)}</td><td class="num m">${e.length}</td><td class="num g">${m[0] || ''}</td><td class="num">${m[1] || ''}</td><td class="num">${m[2] || ''}</td>
        <td class="num">${w}勝${l}敗${d ? d + '分' : ''}</td><td class="num m">${rate == null ? '' : rate.toFixed(1) + '%'}</td></tr>`;
    }).join('');
    return rows ? `<section><h2 class="sec">ブロック別の成績</h2>
      <div class="tablewrap"><table class="ranking blocks"><thead><tr><th>ブロック</th><th>出場</th><th>優勝</th><th>準優勝</th><th>3位</th><th>勝敗</th><th>勝率</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="note">行を押すと、そのブロックの大会だけを下に表示します。ブロックは大会名（地名）から、わからないときは参加者の地区から決めています。</p></section>` : '';
  }
  const playerKey = (pid, name) => pid ? String(pid) : 'n:' + name;
  const playerHref = key => '#/p/' + encodeURIComponent(key);
  const medalText = m => [m[0] && `優勝${m[0]}`, m[1] && `準優勝${m[1]}`, m[2] && `3位${m[2]}`].filter(Boolean).join('・') || '入賞なし';

  // 大会の詳細：メジャーは results.json、それ以外は年ごとのファイル
  const yearFiles = {};
  async function getTournament(id) {
    if (DATA.t[id]) return DATA.t[id];
    const all = await loadAll();
    const t = all.byId.get(id);
    if (!t) return null;
    const y = t.date.slice(0, 4);
    if (!yearFiles[y]) yearFiles[y] = getJson(`y${y}.json`).catch(e => { delete yearFiles[y]; throw e; });
    const data = await yearFiles[y];
    return data[id] || null;
  }

  const nav = cur => `<nav class="topnav" aria-label="ページ">${[['#/', 'major', 'メジャー大会'], ['#/players', 'players', '選手の戦績'], ['#/all', 'all', 'すべての大会'], ['#/year', 'year', '年間成績']]
    .map(([h, k, l]) => `<a href="${h}"${cur === k ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;

  /* ---------------- トップ：大会一覧 ---------------- */
  const home = { ev: ls.get('ev') || 'all', q: '' };

  function groups() {
    const map = new Map();
    for (const t of INDEX) {
      const k = t.event + t.edition;
      if (!map.has(k)) map.set(k, { key: k, event: t.event, edition: t.edition, date: t.date, items: [] });
      const g = map.get(k);
      g.items.push(t);
      if (t.date > g.date) g.date = t.date;
    }
    const order = d => /無差別|本戦|^A$|決定戦$|決勝/.test(d) && !/女/.test(d) ? 0 : /女/.test(d) ? 2 : 1;
    for (const g of map.values()) g.items.sort((a, b) => order(a.division) - order(b.division) || b.count - a.count);
    return [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
  }

  function renderHome() {
    document.title = 'メジャー大会戦績';
    const chip = (v, l) => `<button class="chip" data-ev="${v}" aria-pressed="${home.ev === v}">${l}</button>`;
    app.innerHTML = `${nav('major')}
      <header>
        <div class="eyebrow">名人戦 ・ 全日本選手権 ・ 王座戦</div>
        <h1>メジャー大会戦績</h1>
        <div class="meta">${INDEX.length}大会（${INDEX[INDEX.length - 1].date.slice(0, 4)}〜${INDEX[0].date.slice(0, 4)}年）の順位と全対局。
          データは<a href="https://www.othello.gr.jp/rate/rate_tournaments" target="_blank" rel="noopener">日本オセロ連盟レーティング</a>から。</div>
      </header>
      <div class="tools">
        <input type="search" id="hq" placeholder="選手名・大会名・年で検索（例：高梨 悠介、2019）" value="${esc(home.q)}" aria-label="大会を検索">
        <div class="chips">${chip('all', 'すべて')}${chip('名人戦', '名人戦')}${chip('全日本', '全日本選手権')}${chip('王座戦', '王座戦')}</div>
      </div>
      <div class="cards" id="cards"></div>
      <footer>各大会の順位は、日本オセロ連盟レーティングの大会ページの掲載順です。</footer>`;
    app.querySelector('#hq').addEventListener('input', e => { home.q = e.target.value; renderCards(); });
    app.querySelectorAll('[data-ev]').forEach(b => b.addEventListener('click', () => {
      home.ev = b.dataset.ev; ls.set('ev', home.ev);
      app.querySelectorAll('[data-ev]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderCards();
    }));
    renderCards();
  }

  // 検索用に名前をそろえる（空白を無視、髙→高 など）
  const norm = s => String(s).normalize('NFKC').replace(/\s+/g, '').replace(/髙/g, '高').replace(/﨑/g, '崎').toLowerCase();
  let PEOPLE = null; // 大会ID → [{i, name, key, rank, w, l, d}]
  function people() {
    if (PEOPLE) return PEOPLE;
    PEOPLE = {};
    for (const t of INDEX) {
      PEOPLE[t.id] = DATA.t[t.id].players.map((p, i) => {
        const g = p[7].filter(Boolean);
        return { i, name: p[1], pk: playerKey(p[5], p[1]), key: norm(p[1]) + '|' + norm(p[9] || ''), rank: p[0],
          w: g.filter(x => x[0] === '○').length, l: g.filter(x => x[0] === '×').length, d: g.filter(x => x[0] === '△').length };
      });
    }
    return PEOPLE;
  }

  function renderCards() {
    const q = norm(home.q);
    const P = q ? people() : null;
    const names = new Map(); // 名前 → 選手キー
    let shown = 0;
    let h = '', year = '';
    for (const g of groups()) {
      if (home.ev !== 'all' && g.event !== home.ev) continue;
      const groupHit = !q || norm(title(g) + g.date + g.date.replace(/-/g, '.')).includes(q);
      const items = [];
      for (const t of g.items) {
        const hits = q ? P[t.id].filter(p => p.key.includes(q)) : [];
        hits.forEach(p => names.set(p.name, p.pk));
        if (groupHit || hits.length || norm(t.name + t.division).includes(q)) items.push({ t, hits });
      }
      if (!items.length) continue;
      shown += items.length;
      const y = g.date.slice(0, 4);
      if (y !== year) { h += `<div class="year">${y}</div>`; year = y; }
      h += `<section class="card"><div class="hd"><b><span class="ev">${esc(g.event)}</span>${esc(title(g))}</b><span>${ymd(g.items[g.items.length - 1].date)}</span></div>
        ${items.map(({ t, hits }) => {
          const right = hits.length
            ? hits.slice(0, 3).map(p => `<span class="hit"><em>${p.rank ? p.rank + '位' : '−'}</em>${esc(p.name)} <small>${p.w}勝${p.l}敗${p.d ? p.d + '分' : ''}</small></span>`).join('') + (hits.length > 3 ? `<small>ほか${hits.length - 3}名</small>` : '')
            : `<span><em>1位</em>${esc(t.winner)}</span>`;
          const href = hits.length === 1 ? `#/t/${t.id}/p/${hits[0].i}` : `#/t/${t.id}`;
          return `<a class="div" href="${href}"><span class="dn">${esc(t.division)}<small>${t.count}名・${t.rounds}回戦</small></span><span class="w1">${right}</span></a>`;
        }).join('')}</section>`;
    }
    // 選手名で検索したときのまとめ
    let head = '';
    if (q && names.size) {
      const list = [...names.keys()];
      head = `<p class="found">${list.length === 1
        ? `<b>${esc(list[0])}</b> のメジャー大会：${shown}大会　<a class="more" href="${playerHref(names.get(list[0]))}">ほかの大会も含めた戦績 →</a>`
        : `該当する選手 ${list.length}名・${shown}大会`}</p>`;
      if (list.length > 1 && list.length <= 20)
        head += `<div class="chips">${list.map(n => `<button class="chip" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
    }
    const el = document.getElementById('cards');
    el.innerHTML = head + (h || '<p class="empty">該当する大会がありません。</p>');
    el.querySelectorAll('[data-name]').forEach(b => b.addEventListener('click', () => {
      home.q = b.dataset.name; document.getElementById('hq').value = home.q; renderCards();
    }));
  }

  /* ---------------- 大会ページ ---------------- */
  let T = null; // 表示中の大会
  const view = { tab: 'stand', q: '', wins: 'all', round: 1, open: new Set() };

  function prep(t) {
    // players: [rank, name, abbr, region, dan, pid, rate, games]  games[r]: [結果, 石数|null, 相手の番号] か 0
    t.P = t.players.map((p, i) => {
      const games = p[7].map(g => g ? { res: g[0], st: g[1], opp: g[2] } : null);
      const w = games.filter(g => g && g.res === '○').length;
      const l = games.filter(g => g && g.res === '×').length;
      const d = games.filter(g => g && g.res === '△').length;
      return { i, rank: p[0], name: p[1], abbr: p[2], region: p[3], dan: p[4], pid: p[5], rate: p[6], first: !!p[8], old: p[9] || '', games, w, l, d, score: w + d / 2 };
    });
    return t;
  }

  const wl = p => `${p.w}勝${p.l}敗${p.d ? p.d + '分' : ''}`;
  const sub = p => [p.dan, p.region].filter(Boolean).join('・');
  const line = p => [sub(p), wl(p)].filter(Boolean).join(' ・ ');
  const discs = p => `<div class="discs" aria-hidden="true">${p.games.map(g => `<span class="d${!g ? ' n' : g.res === '○' ? ' w' : g.res === '△' ? ' h' : ''}"></span>`).join('')}</div>`;
  const oppOf = g => typeof g.opp === 'number' ? T.P[g.opp] : null;
  function opponentStones(p, r) {
    const g = p.games[r]; const o = oppOf(g);
    const og = o && o.games[r];
    return og && og.st != null ? og.st : null;
  }

  const tTitle = t => t.event ? title(t) : t.name;
  // 大会のデータの出どころ：連盟の大会結果ページ・自作レーティングサイト・連盟レーティング
  const srcLabel = (t, comp, own, rate) => !t.src ? rate : t.src.includes('competition_result') ? comp : own;

  async function renderTournament(id, openIdx, openKey) {
    app.innerHTML = '<p class="empty">読み込み中…</p>';
    if (!cache[id]) {
      const raw = await getTournament(id);
      if (!raw) { app.innerHTML = `${nav('')}<p class="empty">この大会は見つかりませんでした。</p>`; return; }
      cache[id] = prep(raw);
    }
    if (openKey != null) {
      const hit = cache[id].P.find(p => playerKey(p.pid, p.name) === openKey);
      openIdx = hit ? hit.i : null;
    }
    if (!T || T.id !== id || openIdx != null) { view.tab = 'stand'; view.q = ''; view.wins = 'all'; view.round = 1; view.open = new Set(openIdx != null ? [openIdx] : []); }
    T = cache[id];
    document.title = T.event ? `${title(T)} ${T.division === '本戦' ? '' : T.division} 結果` : `${T.name} 結果`;
    const sibs = T.event ? INDEX.filter(x => x.event === T.event && x.edition === T.edition).sort((a, b) => a.id - b.id) : [];
    const P = T.P;
    const top = P.slice(0, 3);
    const yearsHint = T.hasStones ? '' : '・石数の記録なし';
    app.innerHTML = `${nav(T.event ? 'major' : 'all')}
      <header>
        <div class="eyebrow">${T.event ? `<a href="#/">← メジャー大会</a>` : `<a href="#/all/${T.date.slice(0, 4)}">← ${T.date.slice(0, 4)}年の大会</a>`} ・ ${ymd(T.date)}</div>
        <h1>${esc(tTitle(T))}${T.event && T.division !== '本戦' ? `<br><span style="font-size:.7em">${esc(T.division)}</span>` : ''}</h1>
        <div class="meta">${T.event ? '全国大会' : esc(blockLabel(T.block))} ・ ${P.length}名参加 ・ ${T.rounds}回戦${yearsHint} ・ <a href="${esc(T.src || SRC + T.id)}" target="_blank" rel="noopener">${srcLabel(T, '元のページ（連盟の大会結果）', '元のページ（自作レーティングサイト）', '連盟レーティングの元ページ')}</a></div>
      </header>
      ${sibs.length > 1 ? `<nav class="sib" aria-label="同じ大会のほかの部門">${sibs.map(s => `<a href="#/t/${s.id}" ${s.id === T.id ? 'aria-current="page"' : ''}>${esc(s.division)}</a>`).join('')}</nav>` : ''}
      ${top.length ? `<section class="final">
        <div class="ttl"><h2>1位</h2><span>${P.length}名中</span></div>
        <div class="champ"><span class="nm">${esc(top[0].name)}</span><span class="sub">${esc(line(top[0]))}</span>${discs(top[0])}</div>
        ${top.length > 1 ? `<div class="podium">${top.slice(1).map((p, k) => `<div><span class="pl">${k + 2}位</span><span class="nm">${esc(p.name)}</span><span class="sub">${esc(line(p))}</span></div>`).join('')}</div>` : ''}
      </section>` : ''}
      <div class="tabs" role="tablist">
        <button role="tab" data-tab="stand" aria-selected="${view.tab === 'stand'}">順位表</button>
        <button role="tab" data-tab="games" aria-selected="${view.tab === 'games'}">対局表</button>
      </div>
      <div id="body"></div>
      <footer>出典：<a href="${esc(T.src || SRC + T.id)}" target="_blank" rel="noopener">${srcLabel(T, '日本オセロ連盟 大会結果', '自作レーティングサイト', '日本オセロ連盟レーティング')}「${esc(T.name)}」</a>${srcLabel(T, '（連盟レーティングにまだ載っていない大会）', '（連盟のページにまだ載っていない大会。石数の記録なし）', '')}。順位は元ページの掲載順。名前をタップすると全対局が見られます。</footer>`;
    app.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => {
      view.tab = b.dataset.tab;
      app.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-selected', x === b));
      renderBody();
    }));
    renderBody();
    window.scrollTo(0, 0);
    if (openIdx != null) {
      const row = document.querySelector(`.row[data-p="${openIdx}"]`);
      if (row) { row.scrollIntoView({ block: 'start' }); row.focus({ preventScroll: true }); }
    }
  }

  function renderBody() {
    const body = document.getElementById('body');
    if (view.tab === 'stand') renderStand(body); else renderGames(body);
  }

  function renderStand(body) {
    const scores = [...new Set(T.P.map(p => p.score))].sort((a, b) => b - a);
    const chip = (v, l) => `<button class="chip" data-w="${v}" aria-pressed="${String(view.wins) === String(v)}">${l}</button>`;
    body.innerHTML = `<div class="tools">
        <input type="search" id="sq" placeholder="名前・地区・段位で検索（例：近畿、七段）" value="${esc(view.q)}" aria-label="選手を検索">
        <div class="chips">${chip('all', '全員')}${scores.slice(0, 6).map(s => chip(s, s + '勝')).join('')}</div>
      </div>
      <div class="list" id="list" style="margin-top:14px"></div>`;
    body.querySelector('#sq').addEventListener('input', e => { view.q = e.target.value; renderList(); });
    body.querySelectorAll('[data-w]').forEach(b => b.addEventListener('click', () => {
      view.wins = b.dataset.w === 'all' ? 'all' : +b.dataset.w;
      body.querySelectorAll('[data-w]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderList();
    }));
    renderList();
  }

  function renderList() {
    const q = view.q.trim().toLowerCase();
    const list = T.P.filter(p => (view.wins === 'all' || p.score === view.wins) &&
      (!q || [p.name, p.old, p.region, p.dan, p.abbr].join(' ').toLowerCase().includes(q)));
    let h = '', last = null;
    for (const p of list) {
      if (p.score !== last) { h += `<div class="grouphead">${p.score}勝</div>`; last = p.score; }
      const open = view.open.has(p.i);
      h += `<div class="row" role="button" tabindex="0" aria-expanded="${open}" data-p="${p.i}">
          <span class="rk num${p.rank && p.rank <= 3 ? ' top' : ''}">${p.rank ?? ''}</span>
          <span class="who"><div class="nm">${esc(p.name)}${p.first ? '<span class="tag">初出場</span>' : ''}</div><div class="sub">${esc(sub(p))}</div></span>
          <span class="right"><span class="wl num">${wl(p)}</span>${discs(p)}</span>
        </div>${open ? detail(p) : ''}`;
    }
    const el = document.getElementById('list');
    el.innerHTML = h || '<p class="empty">該当する選手がいません。</p>';
    el.querySelectorAll('.row').forEach(r => {
      const toggle = () => { const i = +r.dataset.p; view.open.has(i) ? view.open.delete(i) : view.open.add(i); renderList(); };
      r.addEventListener('click', toggle);
      r.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    });
    el.querySelectorAll('[data-jump]').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      const i = +b.dataset.jump; view.open.add(i); view.q = ''; view.wins = 'all';
      renderStand(document.getElementById('body'));
      const row = document.querySelector(`.row[data-p="${i}"]`);
      if (row) { row.scrollIntoView({ block: 'center' }); row.focus({ preventScroll: true }); }
    }));
  }

  function detail(p) {
    const rows = p.games.map((g, r) => {
      if (!g) return `<tr><td class="r">${r + 1}回戦</td><td class="res">−</td><td colspan="2" style="color:var(--muted)">対局なし</td></tr>`;
      const o = oppOf(g);
      const os = opponentStones(p, r);
      const sc = g.st != null ? `${g.st}−${os ?? '?'}` : '';
      return `<tr><td class="r">${r + 1}回戦</td><td class="res${g.res === '○' ? ' w' : ''}">${g.res}</td>
        <td>${o ? `<button class="link" data-jump="${o.i}">${esc(o.name)}</button> <span style="color:var(--muted);font-size:12px">${o.rank ? o.rank + '位・' : ''}${wl(o)}</span>` : esc(g.opp)}</td>
        <td class="sc num">${sc}</td></tr>`;
    }).join('');
    let rate = '';
    if (p.rate) {
      const diff = p.rate[1] - p.rate[0];
      rate = `<span>レート ${p.rate[0]}→${p.rate[1]}（<span class="${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${diff}</span>）</span>`;
    }
    return `<div class="detail"><table>${rows}</table>
      <div class="sum">${rate}<a href="${playerHref(playerKey(p.pid, p.name))}">${esc(p.name)} の全戦績</a>${p.pid ? `<a href="${PLAYER}${p.pid}" target="_blank" rel="noopener">連盟レーティングの選手ページ</a>` : ''}</div></div>`;
  }

  function renderGames(body) {
    if (view.round > T.rounds) view.round = 1;
    body.innerHTML = `<div class="tools"><div class="chips">${Array.from({ length: T.rounds }, (_, i) =>
      `<button class="chip" data-r="${i + 1}" aria-pressed="${view.round === i + 1}">${i + 1}回戦</button>`).join('')}</div></div>
      <div class="games" id="games" style="margin-top:14px"></div>`;
    body.querySelectorAll('[data-r]').forEach(b => b.addEventListener('click', () => {
      view.round = +b.dataset.r;
      body.querySelectorAll('[data-r]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderPairs();
    }));
    renderPairs();
  }

  function renderPairs() {
    const r = view.round - 1;
    const seen = new Set(), pairs = [];
    for (const p of T.P) {
      const g = p.games[r];
      if (!g || seen.has(p.i)) continue;
      const o = oppOf(g);
      seen.add(p.i); if (o) seen.add(o.i);
      // 勝った側を左に
      if (o && g.res === '×') pairs.push([o, p]); else pairs.push([p, o]);
    }
    pairs.sort((a, b) => (a[0].rank ?? 1e9) - (b[0].rank ?? 1e9));
    const side = (p, lose, right) => p
      ? `<div class="side${right ? ' r' : ''}"><span class="nm${lose ? ' lose' : ''}">${esc(p.name)}</span><span class="sub">${esc(sub(p))}${p.rank ? '・' + p.rank + '位' : ''}</span></div>`
      : `<div class="side${right ? ' r' : ''}"><span class="nm lose">不明</span></div>`;
    const h = pairs.map(([a, b], k) => {
      const ga = a.games[r];
      const draw = ga.res === '△';
      const sb = b ? b.games[r] : null;
      const score = ga.st != null
        ? `<span>${ga.st}</span><span class="dash">−</span><span class="l">${sb && sb.st != null ? sb.st : '?'}</span>`
        : `<span class="mark">${draw ? '△' : '○'}</span><span class="dash">−</span><span class="l mark">${draw ? '△' : '×'}</span>`;
      return `<div class="game"><span class="no num">${k + 1}</span>${side(a, false, false)}<span class="score num">${score}</span>${side(b, !draw, true)}</div>`;
    }).join('');
    document.getElementById('games').innerHTML = h || '<p class="empty">この回戦の対局はありません。</p>';
  }

  /* ---------------- 選手の戦績：検索と入賞回数ランキング ---------------- */
  const pv = { q: '', scope: ls.get('scope') || 'all' };
  const loading = (cur) => { app.innerHTML = `${nav(cur)}<p class="empty">選手のデータを読み込み中…（初回だけ少し時間がかかります）</p>`; };
  const failed = () => { app.innerHTML = `${nav('')}<p class="empty">データを読み込めませんでした。ページを再読み込みしてください。</p>`; };

  async function renderPlayers() {
    document.title = '選手の戦績 | メジャー大会戦績';
    if (!ALL) loading('players');
    try { await loadAll(); } catch (e) { return failed(); }
    app.innerHTML = `${nav('players')}
      <header>
        <div class="eyebrow">連盟レーティングの全${ALL.T.length.toLocaleString()}大会から</div>
        <h1>選手の戦績</h1>
        <div class="meta">名前で検索すると、その選手が出た大会の順位と、優勝・準優勝・3位の回数が見られます。</div>
      </header>
      <div class="tools">
        <input type="search" id="pq" placeholder="選手名で検索（例：高梨 悠介、たかはし）" value="${esc(pv.q)}" aria-label="選手を検索" autocomplete="off">
      </div>
      <div id="pbody"></div>
      <footer>優勝・準優勝・3位は、連盟レーティングの大会ページの順位1〜3位を数えています。大会名に「予選」が入る大会は数えていません。同じ大会の別クラス（B級・ビギナー部門など）も1大会として数えます。</footer>`;
    const input = app.querySelector('#pq');
    input.addEventListener('input', e => { pv.q = e.target.value; renderPlayersBody(); });
    renderPlayersBody();
    if (!matchMedia('(hover:none)').matches) input.focus();

    function renderPlayersBody() {
      const el = document.getElementById('pbody');
      const q = norm(pv.q);
      if (q) {
        const hits = ALL.P.filter(p => p.search.includes(q)).slice(0, 80);
        el.innerHTML = hits.length ? `<div class="list">${hits.map(p => `
          <a class="row" href="${playerHref(p.key)}">
            <span class="rk"></span>
            <span class="who"><div class="nm">${esc(p.name)}</div><div class="sub">${esc([p.region, p.dan, p.all[3] + '大会出場', p.lastDate.slice(0, 4) + '年まで'].filter(Boolean).join('・'))}</div></span>
            <span class="right"><span class="wl">${medalText(p.all)}</span>${p.major[3] ? `<span class="sub2">メジャー：${medalText(p.major)}</span>` : ''}</span>
          </a>`).join('')}</div>` : '<p class="empty">該当する選手がいません。</p>';
        return;
      }
      // 'all'・'major'・'b:ブロック名'
      if (pv.scope.startsWith('b:') && !BLOCKS.includes(pv.scope.slice(2))) pv.scope = 'all';
      const of = pv.scope === 'all' ? (p => p.all) : pv.scope === 'major' ? (p => p.major) : (p => blockMedals(p, pv.scope.slice(2)));
      const top = ALL.P.map(p => [p, of(p)]).filter(([, m]) => m[0] + m[1] + m[2] > 0)
        .sort(([, a], [, b]) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2] || a[3] - b[3]).slice(0, 100);
      let rank = 0, prev = '';
      const rows = top.map(([p, m], i) => {
        const sig = m.slice(0, 3).join(',');
        if (sig !== prev) { rank = i + 1; prev = sig; }
        return `<tr><td class="num c">${rank}</td>
          <td><a href="${playerHref(p.key)}">${esc(p.name)}</a><small>${esc(p.region)}</small></td>
          <td class="num g">${m[0] || ''}</td><td class="num">${m[1] || ''}</td><td class="num">${m[2] || ''}</td><td class="num m">${m[3]}</td></tr>`;
      }).join('');
      const opt = (v, l) => `<option value="${esc(v)}"${pv.scope === v ? ' selected' : ''}>${esc(l)}</option>`;
      el.innerHTML = `<div class="tools"><label class="sel">対象の大会
          <select id="scope">${opt('all', 'すべての大会')}${opt('major', 'メジャー大会（名人戦・全日本・王座戦）')}
            <optgroup label="ブロックごと">${BLOCKS.map(b => opt('b:' + b, blockLabel(b))).join('')}</optgroup></select></label></div>
        <h2 class="sec">優勝回数ランキング<small>${esc(pv.scope.startsWith('b:') ? blockLabel(pv.scope.slice(2)) : pv.scope === 'major' ? 'メジャー大会' : 'すべての大会')}</small></h2>
        ${rows ? `<div class="tablewrap"><table class="ranking"><thead><tr><th>順位</th><th>選手</th><th>優勝</th><th>準優勝</th><th>3位</th><th>出場</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="empty">入賞した選手がいません。</p>'}`;
      el.querySelector('#scope').addEventListener('change', e => { pv.scope = e.target.value; ls.set('scope', pv.scope); renderPlayersBody(); });
    }
  }

  /* ---------------- 選手ページ ---------------- */
  const sv = { key: null, f: 'all', q: '', b: '' };
  async function renderPlayer(key) {
    if (!ALL) loading('players');
    try { await loadAll(); } catch (e) { return failed(); }
    const p = ALL.byKey.get(key);
    if (!p) { app.innerHTML = `${nav('players')}<p class="empty">この選手は見つかりませんでした。</p>`; return; }
    if (sv.key !== key) Object.assign(sv, { key, f: 'all', q: '', b: '' });
    document.title = `${p.name} の戦績 | メジャー大会戦績`;
    const tile = (n, l, cls = '') => `<div class="tile${cls}"><b class="num">${n}</b><span>${l}</span></div>`;
    const tiles = m => `${tile(m[0], '優勝', ' gold')}${tile(m[1], '準優勝')}${tile(m[2], '3位')}${tile(m[3], '出場')}`;
    const best = p.e.filter(x => !x.t.prelim && x.rank).sort((a, b) => a.rank - b.rank)[0];
    const meta = [p.region, p.dan, p.rate ? `レート ${p.rate}（${ymd(p.rateDate)}時点）` : '', p.other.length ? `別表記：${p.other.join('、')}` : ''].filter(Boolean);
    app.innerHTML = `${nav('players')}
      <header>
        <div class="eyebrow"><a href="#/players">← 選手の戦績</a></div>
        <h1>${esc(p.name)}</h1>
        <div class="meta">${esc(meta.join(' ・ '))}${/^\d+$/.test(p.key) ? ` ・ <a href="${PLAYER}${p.key}" target="_blank" rel="noopener">連盟レーティングの選手ページ</a>` : ''}</div>
      </header>
      <section class="final stats">
        <div class="ttl"><h2>すべての大会</h2><span>${ymd(p.e[0].t.date)}〜${ymd(p.lastDate)}${best ? ` ・ 最高 ${best.rank}位` : ''}</span></div>
        <div class="tiles">${tiles(p.all)}</div>
      </section>
      ${p.major[3] ? `<section class="stats sub-stats">
        <div class="ttl"><h2>メジャー大会</h2><span>名人戦・全日本選手権・王座戦（部門別を含む）</span></div>
        <div class="tiles">${tiles(p.major)}</div>
      </section>` : ''}
      ${blockTable(p)}
      <div class="tools">
        <div class="chips" id="pf"></div>
        <div class="chips" id="pb"></div>
        <input type="search" id="eq" placeholder="大会名・年で絞り込み（例：名人戦、2019）" value="${esc(sv.q)}" aria-label="大会を絞り込み">
      </div>
      <div id="hist"></div>
      <footer>大会名をタップすると、その大会でのこの選手の全対局が見られます。「予選」の大会は入賞回数に数えていません。</footer>`;
    app.querySelector('#eq').addEventListener('input', e => { sv.q = e.target.value; renderHist(); });
    app.querySelectorAll('[data-block]').forEach(r => {
      const pick = () => {
        sv.b = sv.b === r.dataset.block ? '' : r.dataset.block; renderHist();
        if (sv.b) document.getElementById('pf').scrollIntoView({ block: 'start', behavior: 'smooth' });
      };
      r.addEventListener('click', pick);
      r.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    });
    renderHist();
    window.scrollTo(0, 0);

    function renderHist() {
      const filters = [['all', 'すべて', () => true], ['major', 'メジャー大会', x => x.t.major], ['podium', '3位以内', x => !x.t.prelim && x.rank >= 1 && x.rank <= 3], ['win', '優勝', x => !x.t.prelim && x.rank === 1]];
      const pf = document.getElementById('pf');
      pf.innerHTML = filters.map(([v, l, f]) => `<button class="chip" data-f="${v}" aria-pressed="${sv.f === v}">${l}（${p.e.filter(f).length}）</button>`).join('');
      pf.querySelectorAll('[data-f]').forEach(b => b.addEventListener('click', () => { sv.f = b.dataset.f; renderHist(); }));
      const f = filters.find(x => x[0] === sv.f)[2];
      const pb = document.getElementById('pb');
      pb.innerHTML = sv.b ? `<button class="chip" data-clear aria-pressed="true">${esc(blockLabel(sv.b))}の大会だけ ✕</button>` : '';
      pb.hidden = !sv.b;
      if (sv.b) pb.querySelector('[data-clear]').addEventListener('click', () => { sv.b = ''; renderHist(); });
      app.querySelectorAll('[data-block]').forEach(r => r.setAttribute('aria-pressed', r.dataset.block === sv.b));
      const q = norm(sv.q);
      const list = p.e.filter(x => f(x) && (!sv.b || x.t.block === sv.b) && (!q || norm(x.t.name + x.t.date + ymd(x.t.date)).includes(q))).slice().reverse();
      let h = '', year = '';
      for (const x of list) {
        const y = x.t.date.slice(0, 4);
        if (y !== year) { h += `<div class="grouphead">${y}年</div>`; year = y; }
        const top = !x.t.prelim && x.rank >= 1 && x.rank <= 3;
        h += `<a class="row" href="#/t/${x.t.id}/u/${encodeURIComponent(p.key)}">
          <span class="rk num${top ? ' top' : ''}">${x.rank || '−'}</span>
          <span class="who"><div class="nm">${esc(x.t.name)}${x.t.major ? '<span class="tag">メジャー</span>' : ''}${x.t.prelim ? '<span class="tag gray">予選</span>' : ''}</div><div class="sub">${ymd(x.t.date)} ・ ${esc(blockLabel(x.t.block))} ・ ${x.t.count}名中 ${x.rank ? x.rank + '位' : ''}</div></span>
          <span class="right"><span class="wl num">${x.w}勝${x.l}敗${x.d ? x.d + '分' : ''}</span>${top ? `<span class="medal m${x.rank}">${['優勝', '準優勝', '3位'][x.rank - 1]}</span>` : ''}</span>
        </a>`;
      }
      document.getElementById('hist').innerHTML = h ? `<div class="list">${h}</div>` : '<p class="empty">該当する大会がありません。</p>';
    }
  }

  /* ---------------- すべての大会 ---------------- */
  const av = { q: '', b: '' };
  async function renderAll(year) {
    document.title = 'すべての大会 | メジャー大会戦績';
    if (!ALL) loading('all');
    try { await loadAll(); } catch (e) { return failed(); }
    const years = [...new Set(ALL.T.map(t => t.date.slice(0, 4)))].sort().reverse();
    if (!years.includes(year)) year = years[0];
    app.innerHTML = `${nav('all')}
      <header>
        <div class="eyebrow">${years[years.length - 1]}〜${years[0]}年</div>
        <h1>すべての大会</h1>
        <div class="meta">連盟レーティングに載っている${ALL.T.length.toLocaleString()}大会の順位と全対局。</div>
      </header>
      <div class="tools">
        <input type="search" id="aq" placeholder="大会名で検索（例：流山オープン、九州）" value="${esc(av.q)}" aria-label="大会を検索">
        <div class="chips" id="years">${years.map(y => `<a class="chip" href="#/all/${y}" aria-pressed="${y === year}">${y}</a>`).join('')}</div>
        <div class="chips" id="ab">${['', ...BLOCKS].map(b => `<button class="chip" data-b="${esc(b)}" aria-pressed="${av.b === b}">${b ? esc(blockLabel(b)) : 'すべてのブロック'}</button>`).join('')}</div>
      </div>
      <div id="alist"></div>`;
    app.querySelector('#aq').addEventListener('input', e => { av.q = e.target.value; renderAllList(); });
    app.querySelectorAll('#ab [data-b]').forEach(b => b.addEventListener('click', () => {
      av.b = b.dataset.b;
      app.querySelectorAll('#ab [data-b]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderAllList();
    }));
    renderAllList();

    function renderAllList() {
      const q = norm(av.q);
      document.getElementById('years').hidden = !!q;
      let list = q ? ALL.T.filter(t => norm(t.name).includes(q)) : ALL.T.filter(t => t.date.startsWith(year));
      if (av.b) list = list.filter(t => t.block === av.b);
      list = list.slice().reverse();
      const more = list.length > 300 ? list.length - 300 : 0;
      list = list.slice(0, 300);
      let h = '', y0 = '';
      for (const t of list) {
        const y = t.date.slice(0, 4);
        if (q && y !== y0) { h += `<div class="grouphead">${y}年</div>`; y0 = y; }
        h += `<a class="row" href="#/t/${t.id}">
          <span class="rk dt num">${t.date.slice(5).replace('-', '.')}</span>
          <span class="who"><div class="nm">${esc(t.name)}${t.major ? '<span class="tag">メジャー</span>' : ''}${t.prelim ? '<span class="tag gray">予選</span>' : ''}</div><div class="sub">${esc(blockLabel(t.block))} ・ ${t.count}名・${t.rounds}回戦</div></span>
          <span class="right"><span class="wl">${t.winner ? `<em class="w1">1位</em>${esc(t.winner.name)}` : ''}</span></span>
        </a>`;
      }
      document.getElementById('alist').innerHTML = (h ? `<div class="list">${h}</div>` : '<p class="empty">該当する大会がありません。</p>') + (more ? `<p class="empty">ほか${more}大会。名前をもっと詳しく入れてください。</p>` : '');
    }
  }

  /* ---------------- 年間成績：ブロックごとの年間優勝回数・勝ち数 ---------------- */
  const yv = { sort: ls.get('ysort') === 'w' ? 'w' : 'win' };
  async function renderYear(year, block) {
    document.title = '年間成績 | メジャー大会戦績';
    if (!ALL) loading('year');
    try { await loadAll(); } catch (e) { return failed(); }
    const years = [...new Set(ALL.T.map(t => t.date.slice(0, 4)))].sort().reverse();
    if (!years.includes(year)) year = years[0];
    if (!BLOCKS.includes(block)) block = '';
    const href = (y, b) => `#/year/${y}${b ? '/' + encodeURIComponent(b) : ''}`;
    const inScope = t => t.date.startsWith(year) && (!block || t.block === block);
    // 選手ごとに、その年・そのブロックの大会の 出場・優勝・勝・敗・分 を数える
    const all = [];
    for (const p of ALL.P) {
      let n = 0, win = 0, w = 0, l = 0, d = 0;
      for (const x of p.e) {
        if (!inScope(x.t)) continue;
        n++; w += x.w || 0; l += x.l || 0; d += x.d || 0;
        if (x.rank === 1 && !x.t.prelim) win++;
      }
      if (n) all.push({ p, n, win, w, l, d });
    }
    const tcount = ALL.T.filter(inScope).length;
    const label = block ? blockLabel(block) : 'すべてのブロック';
    app.innerHTML = `${nav('year')}
      <header>
        <div class="eyebrow">${years[years.length - 1]}〜${years[0]}年</div>
        <h1>年間成績</h1>
        <div class="meta">ブロックごとに、その年の優勝回数と勝ち数を選手別にまとめた表です。</div>
      </header>
      <div class="tools">
        <div class="chips" id="years">${years.map(y => `<a class="chip" href="${href(y, block)}" aria-pressed="${y === year}">${y}</a>`).join('')}</div>
        <label class="sel">ブロック
          <select id="yb"><option value=""${block ? '' : ' selected'}>すべてのブロック</option>${BLOCKS.map(b => `<option value="${esc(b)}"${b === block ? ' selected' : ''}>${esc(blockLabel(b))}</option>`).join('')}</select></label>
        <div class="chips" id="ys">${[['win', '優勝回数の順'], ['w', '勝ち数の順']].map(([k, l]) => `<button class="chip" data-s="${k}" aria-pressed="${yv.sort === k}">${l}</button>`).join('')}</div>
      </div>
      <div id="ybody"></div>
      <footer>年は1月〜12月（大会の日付）で区切っています。優勝は大会ページの1位で、大会名に「予選」が入る大会は数えていません。勝ち数はその年・そのブロックの大会で勝った対局の数です（引き分けは含みません）。同じ大会の別クラス（B級など）や部門も、それぞれ1大会として数えます。ブロックは大会名の地名から決めています。</footer>`;
    app.querySelector('#yb').addEventListener('change', e => { location.hash = href(year, e.target.value); });
    app.querySelectorAll('#ys [data-s]').forEach(b => b.addEventListener('click', () => {
      yv.sort = b.dataset.s; ls.set('ysort', yv.sort);
      app.querySelectorAll('#ys [data-s]').forEach(x => x.setAttribute('aria-pressed', x === b));
      renderYearBody();
    }));
    renderYearBody();

    function renderYearBody() {
      const key = yv.sort === 'w' ? (r => [r.w, r.win]) : (r => [r.win, r.w]);
      const list = all.slice().sort((a, b) => { const x = key(a), y = key(b); return y[0] - x[0] || y[1] - x[1] || a.n - b.n || a.p.name.localeCompare(b.p.name, 'ja'); });
      let rank = 0, prev = '';
      list.forEach((r, i) => { const sig = key(r).join(','); if (sig !== prev) { rank = i + 1; prev = sig; } r.rank = rank; });
      const shown = list.slice(0, 300);
      const rows = shown.map(r => `<tr><td class="num c">${r.rank}</td>
          <td><a href="${playerHref(r.p.key)}">${esc(r.p.name)}</a><small>${esc(r.p.region)}</small></td>
          <td class="num g">${r.win || ''}</td><td class="num">${r.w}</td><td class="num m">${r.l}</td><td class="num m">${r.n}</td></tr>`).join('');
      const el = document.getElementById('ybody');
      el.innerHTML = `<h2 class="sec">${esc(year)}年 ${esc(label)}<small>${tcount}大会・${list.length}人</small></h2>
        ${rows ? `<div class="tablewrap"><table class="ranking"><thead><tr><th>順位</th><th>選手</th><th>優勝</th><th>勝ち数</th><th>負け数</th><th>出場</th></tr></thead><tbody>${rows}</tbody></table></div>
        ${list.length > shown.length ? `<p class="note">上位${shown.length}人まで表示しています（全${list.length}人はCSVに入っています）。</p>` : ''}
        <div class="tools" style="margin-top:12px"><div class="chips"><button class="chip" id="ycsv">この表をCSVで保存（Excelで開けます）</button></div></div>`
        : '<p class="empty">この年・このブロックの大会はありません。</p>'}`;
      const btn = el.querySelector('#ycsv');
      if (btn) btn.addEventListener('click', () => {
        const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const lines = [['順位', '選手', '地区', '優勝', '勝ち数', '負け数', '引き分け', '出場'].map(q).join(',')]
          .concat(list.map(r => [r.rank, r.p.name, r.p.region, r.win, r.w, r.l, r.d, r.n].map(q).join(',')));
        const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `年間成績_${year}_${block || 'すべてのブロック'}.csv`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
    }
  }

  /* ---------------- 画面の切り替え ---------------- */
  async function route() {
    try {
      if (!DATA) { DATA = await getJson('results.json'); INDEX = DATA.index; }
      const h = location.hash;
      let m;
      if ((m = h.match(/^#\/t\/(\d+)(?:\/p\/(\d+)|\/u\/([^/]+))?/))) { await renderTournament(+m[1], m[2] != null ? +m[2] : null, m[3] != null ? decodeURIComponent(m[3]) : null); return; }
      T = null;
      if ((m = h.match(/^#\/p\/([^/]+)/))) await renderPlayer(decodeURIComponent(m[1]));
      else if (h.startsWith('#/players')) await renderPlayers();
      else if ((m = h.match(/^#\/all(?:\/(\d{4}))?/))) await renderAll(m[1]);
      else if ((m = h.match(/^#\/year(?:\/(\d{4}))?(?:\/([^/]+))?/))) await renderYear(m[1], m[2] ? decodeURIComponent(m[2]) : '');
      else renderHome();
      window.scrollTo(0, 0);
    } catch (e) {
      console.error(e);
      app.innerHTML = '<p class="empty">データを読み込めませんでした。ページを再読み込みしてください。</p>';
    }
  }
  window.addEventListener('hashchange', route);
  route();
})();
