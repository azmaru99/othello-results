#!/usr/bin/env python3
"""
日本オセロ連盟の「大会結果」ページ（https://www.othello.gr.jp/competition_result）から
新しい大会を取り込んで、players.json と yXXXX.json に足す。

  python3 fetch_competition.py              # 取り込んでファイルを書きかえる
  python3 fetch_competition.py --dry-run    # 何が入るかを表示するだけ
  python3 fetch_competition.py --offline DIR  # DIR の保存済みHTMLで試す（テスト用）

- 結果表は SLIM（中島哲也氏作）の形式のものを読む。1ページに表が2つ以上あれば、それぞれ1大会にする
- すでにサイトにある大会（日付が前後7日以内で、参加者の6割以上が同じ）は足さない。
  連盟レーティングや自作サイトのデータが後から入ると、こちらで足した分は自然に消える
- 足した大会の番号は 20000000 + 大会結果ページの番号×10 + 表の順番
- 取得したページは competition_cache.json に保存し、2回目からはそれを使う
"""
import datetime
import glob
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.request
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.abspath(__file__))  # このファイルはリポジトリの一番上に置く
CACHE_PATH = os.path.join(ROOT, 'competition_cache.json')
LIST_URL = 'https://www.othello.gr.jp/competition_result'
PAGE_URL = 'https://www.othello.gr.jp/competition_result/'
ID_BASE = 20000000
LOOKBACK_DAYS = 60      # サイトのいちばん新しい大会の、この日数前からの大会結果を見る
REFRESH_DAYS = 14       # 開催からこの日数のあいだは、結果の直しがあるかもしれないので取り直す
MAX_LIST_PAGES = 40
SLEEP = 1.0             # 連盟のサーバーに負担をかけない

DRY = '--dry-run' in sys.argv
OFFLINE = sys.argv[sys.argv.index('--offline') + 1] if '--offline' in sys.argv else None


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- 取得
def fetch(url):
    if OFFLINE:
        name = url.rstrip('/').split('/')[-1]
        if url.rstrip('/') == LIST_URL:
            name = 'list'
        elif '/page/' in url:
            name = 'list' + name
        path = os.path.join(OFFLINE, name + '.html')
        return open(path, encoding='utf8').read() if os.path.exists(path) else ''
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (othello-results updater)'})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read().decode('utf8', errors='replace')
            time.sleep(SLEEP)
            return data
        except Exception as e:  # noqa: BLE001
            log(f'  取得に失敗（{attempt + 1}回目）: {url} {e}')
            time.sleep(5)
    return None


# ---------------------------------------------------------------- 文字の整え
def nfkc(s):
    return unicodedata.normalize('NFKC', s or '').strip()


def norm_name(s):
    s = nfkc(s)
    s = re.sub(r'\s+', '', s).replace('髙', '高').replace('﨑', '崎').lower()
    return s


def strip_tags(s):
    s = re.sub(r'<(script|style)[^>]*>.*?</\1>', '', s, flags=re.S | re.I)
    s = re.sub(r'<br\s*/?>', '\n', s, flags=re.I)
    s = re.sub(r'</(p|div|li|h\d|tr|aside|section|article|pre)>', '\n', s, flags=re.I)
    s = re.sub(r'<[^>]+>', '', s)
    return html.unescape(s).replace('\xa0', ' ').replace('\u3000', ' ')


# ---------------------------------------------------------------- 一覧ページ
def parse_list(page):
    ids = []
    for m in re.finditer(r'competition_result/(\d+)["\'/]', page):
        cid = int(m.group(1))
        if cid not in ids:
            ids.append(cid)
    return ids


# ---------------------------------------------------------------- 結果ページ
ROW1 = re.compile(r'^\s*(\d+)[.．]\s*(.+?)\s+(\d+)\s*勝\s*(\d+)\s*敗\s*(\d+)\s*分\s*(.*)$')
RESULT = re.compile(r'([○×△●])\s*([+\-]?)\s*(\d+)')
DAN = re.compile(r'^([0-9０-９一二三四五六七八九十]+|初|準初)(段|級)$|^(名人|女流名人|王座|女流王座)$')
GRADE = re.compile(r'^(年少|年中|年長|大人|一般|[小中高][0-9０-９]|[0-9０-９]+年(生)?)$')


def parse_rows(lines):
    """SLIM の表（2行で1人）を読む。読めた選手のリストを返す"""
    players = []
    i = 0
    while i < len(lines):
        m = ROW1.match(lines[i].replace('\u3000', ' ').rstrip())
        if not m or i + 1 >= len(lines):
            i += 1
            continue
        rank, body, note = int(nfkc(m.group(1))), m.group(2), m.group(6)
        w, l, d = (int(nfkc(m.group(x))) for x in (3, 4, 5))
        first = re.search(r'[○×△●]', body)
        if not first:
            i += 1
            continue
        head = body[:first.start()].split()
        if len(head) < 2:
            i += 1
            continue
        name, abbr = ' '.join(head[:-1]), head[-1]
        results = [(g[0], g[1], int(nfkc(g[2]))) for g in RESULT.findall(nfkc(body[first.start():]))]
        k = len(results)
        line2 = lines[i + 1].replace('\u3000', ' ')
        line2 = re.sub(r'[+\-＋－]?\s*\d+\s*$', '', line2).split()
        if len(line2) < k:
            i += 1
            continue
        opps = line2[len(line2) - k:] if k else []
        pre = line2[:len(line2) - k]
        dan = next((t for t in reversed(pre) if DAN.match(t)), '')
        region = next((t for t in pre if not DAN.match(t) and not GRADE.match(t)), '')
        players.append({'rank': rank, 'name': name, 'abbr': abbr, 'region': region, 'dan': dan,
                        'w': w, 'l': l, 'd': d, 'results': results, 'opps': opps, 'note': note})
        i += 2
    return players


def parse_page(page):
    """結果ページから、日付・大会名・表のリストを取り出す"""
    text = strip_tags(page)
    m = re.search(r'([^\n]*?)\s*/\s*(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*\([^)]*\)\s*開催', text)
    if not m:
        return None
    meta = nfkc(m.group(1))
    date = f'{int(m.group(2)):04d}-{int(m.group(3)):02d}-{int(m.group(4)):02d}'
    h2 = re.search(r'<h2[^>]*>(.*?)</h2>', page, re.S | re.I)
    h2 = nfkc(strip_tags(h2.group(1))) if h2 else ''
    base = meta or h2
    # 大会名の年が開催日の年と違うとき（入力ミス）は見出しのほうを使う
    y = re.search(r'(20\d\d)年', base)
    if y and y.group(1) != date[:4] and date[:4] + '年' in h2:
        base = re.sub(r'\s*[　 ]*(\S+(が|の)?(全勝)?(優勝|連覇|三連覇)\S*)$', '', h2) or base
    base = re.sub(r'\s+', ' ', base)

    tables = []
    pres = list(re.finditer(r'<pre[^>]*>(.*?)</pre>', page, re.S | re.I))
    if not pres:  # <pre> が無いページは、本文全体から探す
        pres_text = [(strip_tags(page), '')]
    else:
        pres_text = []
        prev_end = 0
        for p in pres:
            before = page[prev_end:p.start()]
            paras = [x for x in re.split(r'</p>|<p[^>]*>', before, flags=re.I)]
            label = ''
            for para in reversed(paras):
                lines = [nfkc(x) for x in strip_tags(para).split('\n') if nfkc(x)]
                if lines and not re.fullmatch(r'[\d\s]+', lines[0]) and not lines[0].startswith('※'):
                    label = lines[0]
                    break
            pres_text.append((html.unescape(re.sub(r'<[^>]+>', '', p.group(1))), label))
            prev_end = p.end()
    for raw, label_before in pres_text:
        lines = raw.replace('\u3000', ' ').replace('\xa0', ' ').split('\n')
        players = parse_rows(lines)
        if len(players) < 2:
            continue
        header = ''
        for ln in lines:
            t = nfkc(ln)
            if ROW1.match(ln.replace('\u3000', ' ')):
                break
            if t and not re.fullmatch(r'[\d/.\-\s]+', t):
                header = t
                break
        tables.append({'header': header, 'label_before': label_before, 'players': players})
    return {'date': date, 'base': base, 'tables': tables}


EVENT_WORDS = ('大会', 'オープン', '戦', '杯', 'カップ', '選手権', 'リーグ', '例会', 'OP', 'チャレンジ', 'ブロック')


def table_name(base, tb, multi):
    label = tb['header'] or (tb['label_before'] if multi else '')
    label = re.sub(r'[(（][^)）]*[)）]', '', nfkc(label)).strip()
    label = re.sub(r'\s+', ' ', label)
    if not label:
        return base
    core = re.sub(r'第?\d+[回期]', '', base).strip()
    if any(wd in label for wd in EVENT_WORDS) or (core and core in label):
        return label
    return f'{base} {label}'


# ---------------------------------------------------------------- 対局の並べかえ
def build_games(players):
    """各選手の対局を回戦ごとに並べる。途中参加・途中棄権の人は相手の記録から回戦を決める"""
    nrounds = max(len(p['results']) for p in players)
    idx = {p['abbr']: i for i, p in enumerate(players)}
    diff_mode = any(sign for p in players for (_, sign, _) in p['results'])

    def stones(res, sign, val, opp):
        if opp == '不戦':
            return None
        if diff_mode:
            if val == 0 and res != '△':
                return None  # 不戦勝・不戦敗
            v = val if sign != '-' else -val
            return (64 + v) // 2  # 空きマスは勝者のもの（連盟ルール）なので、差から石数が決まる
        if val == 0 and res != '△':
            return None
        return val

    games_of = []
    for p in players:
        items = [(r[0].replace('●', '×'), stones(r[0], r[1], r[2], o), o) for r, o in zip(p['results'], p['opps'])]
        games_of.append(items)
    rounds_of = []
    for i, p in enumerate(players):
        items = games_of[i]
        if len(items) == nrounds:
            rounds_of.append(list(range(nrounds)))
            continue
        # 相手の並び（全回戦そろっている人）から回戦を探す
        placed, used = [], set()
        for res, st, o in items:
            r_found = None
            j = idx.get(o)
            if j is not None and len(games_of[j]) == nrounds:
                for r, (_, _, oo) in enumerate(games_of[j]):
                    if oo == p['abbr'] and r not in used:
                        r_found = r
                        break
            placed.append(r_found)
            if r_found is not None:
                used.add(r_found)
        # 決まらなかった対局は、空いている回戦に順番に入れる
        free = [r for r in range(nrounds) if r not in used]
        last = -1
        for n, r in enumerate(placed):
            if r is None:
                cand = [x for x in free if x > last] or free
                r = cand[0]
                free.remove(r)
                placed[n] = r
            last = r
        rounds_of.append(placed)
    out = []
    for i, p in enumerate(players):
        g = [0] * nrounds
        for (res, st, o), r in zip(games_of[i], rounds_of[i]):
            g[r] = [res, st, '不戦' if o == '不戦' or o not in idx else idx[o]]
        out.append(g)
    return nrounds, diff_mode, out


# ---------------------------------------------------------------- ブロック
def base_key(name):
    n = nfkc(name)
    n = re.sub(r'20\d\d', '', n)
    n = re.sub(r'第?\s*\d+\s*[回期]', '', n)
    n = re.sub(r'第[一二三四五六七八九十百]+[回期]', '', n)
    n = re.sub(r'\s*([A-ZＡ-Ｚ]級|[A-Z]クラス|一般|無差別|ビギナー|チャレンジ部門|オープン部門|女子|学生|ジュニア)?\s*(の部|部門)?$', '', n)
    n = re.sub(r'[A-Z]級$', '', n.strip())
    n = re.sub(r'\d+', '', n)
    return re.sub(r'[\s・&＆]', '', n)


class BlockGuesser:
    def __init__(self, blocks, tlist, ydata):
        self.blocks = blocks
        self.by_base = defaultdict(Counter)
        for t in tlist:
            b = blocks[t[6]]
            if b != '全国':
                self.by_base[base_key(t[2])][b] += 1
        self.by_region = defaultdict(Counter)
        for t in ydata.values():
            b = t.get('block')
            if not b or b == '全国':
                continue
            for pl in t['players']:
                if pl[3]:
                    self.by_region[nfkc(pl[3])][b] += 1

    def guess(self, name, players):
        if re.search(r'名人戦|全日本(オセロ)?選手権|王座戦', name) and '予選' not in name:
            return '全国'
        k = base_key(name)
        if k in self.by_base:
            return self.by_base[k].most_common(1)[0][0]
        best = None
        for kk, c in self.by_base.items():
            if len(kk) >= 4 and (kk in k or k in kk) and (best is None or len(kk) > len(best[0])):
                best = (kk, c)
        if best:
            return best[1].most_common(1)[0][0]
        votes = Counter()
        for p in players:
            c = self.by_region.get(nfkc(p['region']))
            if c:
                votes[c.most_common(1)[0][0]] += 1
        return votes.most_common(1)[0][0] if votes else ''


# ---------------------------------------------------------------- メイン
def load_json(path):
    with open(path, encoding='utf8') as f:
        return json.load(f)


def dump_json(path, data):
    with open(path, 'w', encoding='utf8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))


def main():
    pj_path = os.path.join(ROOT, 'players.json')
    PJ = load_json(pj_path)
    blocks = PJ['blocks']
    years = {}
    for path in sorted(glob.glob(os.path.join(ROOT, 'y[0-9][0-9][0-9][0-9].json'))):
        years[os.path.basename(path)[1:5]] = load_json(path)

    # これまでに足した大会をいったん外す（毎回作り直す）
    ours = {t[0] for t in PJ['t'] if t[0] >= ID_BASE}
    old_t = PJ['t']
    keep_t = [t for t in old_t if t[0] < ID_BASE]
    for y in years.values():
        for k in [k for k in y if int(k) >= ID_BASE]:
            del y[k]
    ydata_all = {k: v for y in years.values() for k, v in y.items()}

    # サイトにすでにある大会（日付ごとの参加者）
    existing = defaultdict(list)
    for t in ydata_all.values():
        existing[t['date']].append({norm_name(p[1]) for p in t['players']})
    latest = max(t[1] for t in keep_t)
    cutoff = (datetime.date.fromisoformat(latest) - datetime.timedelta(days=LOOKBACK_DAYS)).isoformat()
    today = datetime.date.today()
    log(f'サイトのいちばん新しい大会: {latest} → {cutoff} 以降の大会結果を見ます')

    cache = load_json(CACHE_PATH) if os.path.exists(CACHE_PATH) else {}

    def get_page(cid):
        c = cache.get(str(cid))
        if c:
            age = (today - datetime.date.fromisoformat(c['fetched'])).days
            fresh = c.get('page') and c['page']['date'] < (today - datetime.timedelta(days=REFRESH_DAYS)).isoformat()
            if fresh or (not c.get('page') and age < 3) or OFFLINE:
                return c.get('page')
        raw = fetch(PAGE_URL + str(cid))
        if raw is None:
            return c.get('page') if c else None
        pg = parse_page(raw)
        cache[str(cid)] = {'fetched': today.isoformat(), 'page': pg}
        return pg

    pages = []
    for n in range(1, MAX_LIST_PAGES + 1):
        lst = fetch(LIST_URL if n == 1 else f'{LIST_URL}/page/{n}')
        if not lst:
            break
        ids = parse_list(lst)
        if not ids:
            break
        dates = []
        for cid in ids:
            pg = get_page(cid)
            if pg:
                dates.append(pg['date'])
                pages.append((cid, pg))
        if dates and max(dates) < cutoff:
            break

    # 大会にする
    guesser = BlockGuesser(blocks, keep_t, ydata_all)
    added = []
    for cid, pg in pages:
        if pg['date'] < cutoff:
            continue
        if not pg['tables']:
            log(f'  表が読めませんでした: {PAGE_URL}{cid} {pg["base"]}')
            continue
        multi = len(pg['tables']) > 1
        for ti, tb in enumerate(pg['tables']):
            players = tb['players']
            names = {norm_name(p['name']) for p in players}
            d0 = datetime.date.fromisoformat(pg['date'])
            dup = False
            for off in range(-7, 8):
                for s in existing.get((d0 + datetime.timedelta(days=off)).isoformat(), []):
                    if len(names & s) >= 0.6 * len(names):
                        dup = True
            name = table_name(pg['base'], tb, multi)
            if dup:
                log(f'  すでにある大会なので飛ばします: {pg["date"]} {name}')
                continue
            nrounds, diff_mode, games = build_games(players)
            added.append({
                'id': ID_BASE + cid * 10 + ti, 'date': pg['date'], 'name': name, 'rounds': nrounds,
                'hasStones': True, 'kind': 2 if '予選' in name else (1 if re.search(r'名人戦|全日本(オセロ)?選手権|王座戦', name) else 0),
                'src': PAGE_URL + str(cid), 'block': guesser.guess(name, players), 'players': players, 'games': games})
    for t in added:
        log(f'  足します: {t["date"]} {t["name"]}（{t["block"] or "ブロック不明"}・{len(t["players"])}名・{t["rounds"]}回戦）')
    log(f'足す大会: {len(added)}')

    # ---- players.json を作り直す
    blk_idx = {b: i for i, b in enumerate(blocks)}
    new_t = keep_t + [[t['id'], t['date'], t['name'], len(t['players']), t['rounds'], t['kind'], blk_idx.get(t['block'], 0)] for t in added]
    order = sorted(range(len(new_t)), key=lambda i: new_t[i][1])  # 日付順（同じ日はもとの順）
    new_t = [new_t[i] for i in order]
    pos_new = {t[0]: i for i, t in enumerate(new_t)}
    old_id = [t[0] for t in old_t]

    people = []
    for key, name, other, region, dan, e in PJ['p']:
        e2 = [[pos_new[old_id[x[0]]]] + x[1:] for x in e if old_id[x[0]] not in ours]
        people.append([key, name, other, region, dan, e2])

    # 名前で選手をさがす
    by_name = defaultdict(list)
    for i, p in enumerate(people):
        for nm in [p[1]] + (p[2].split('|') if p[2] else []):
            by_name[norm_name(nm)].append(i)
    by_key = {p[0]: i for i, p in enumerate(people)}

    def find(pl):
        cands = by_name.get(norm_name(pl['name']), [])
        if not cands:
            return None
        if len(cands) > 1:
            same = [i for i in cands if nfkc(people[i][3]) == nfkc(pl['region'])]
            cands = same or cands
            cands = sorted(cands, key=lambda i: new_t[people[i][5][-1][0]][1] if people[i][5] else '')
        return cands[-1]

    for t in added:
        ti = pos_new[t['id']]
        rows = []
        for pl, g in zip(t['players'], t['games']):
            i = find(pl)
            if i is None:
                key = 'n:' + pl['name']
                i = by_key.get(key)
                if i is None:
                    people.append([key, pl['name'], '', pl['region'], pl['dan'], []])
                    i = len(people) - 1
                    by_key[key] = i
                    by_name[norm_name(pl['name'])].append(i)
            people[i][5].append([ti, pl['rank'], pl['w'], pl['l'], pl['d'], None])
            pid = int(people[i][0]) if people[i][0].isdigit() else None
            rows.append([pl['rank'], pl['name'], pl['abbr'], pl['region'], pl['dan'], pid, None, g, 0, ''])
        y = t['date'][:4]
        years.setdefault(y, {})[str(t['id'])] = {
            'id': t['id'], 'date': t['date'], 'name': t['name'], 'rounds': t['rounds'], 'hasStones': t['hasStones'],
            'kind': t['kind'], 'src': t['src'], 'block': t['block'], 'players': rows}

    for p in people:
        p[5].sort(key=lambda x: (new_t[x[0]][1], x[0]))
    people = [p for p in people if p[5]]
    PJ = {'blocks': blocks, 't': new_t, 'p': people}

    if DRY:
        log('（--dry-run なのでファイルは書きかえません）')
        return
    dump_json(pj_path, PJ)
    for y, data in years.items():
        dump_json(os.path.join(ROOT, f'y{y}.json'), data)
    # 古すぎるページは保存しておく必要がないので消す
    old = (today - datetime.timedelta(days=LOOKBACK_DAYS * 3)).isoformat()
    for k in [k for k, v in cache.items() if v.get('page') and v['page']['date'] < old]:
        del cache[k]
    dump_json(CACHE_PATH, cache)
    log('書きかえました')


if __name__ == '__main__':
    main()
