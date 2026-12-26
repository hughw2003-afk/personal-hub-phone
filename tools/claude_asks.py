#!/usr/bin/env python3
"""Next steps that Hugh sent to Claude from Personal Hub (PC app or iPhone app).

They live in hub-data.json in the private repo hughw2003-afk/personal-hub-sync (the file both apps sync
through). A step sent to Claude has  ask = "queued". This script lists them and writes Claude's answer
back onto the step, so it shows on the workstream card in both apps.

  python3 tools/claude_asks.py list                      # queued steps, with their workstream's context (JSON)
  python3 tools/claude_asks.py set WS STEP working       # "Claude is on it"
  python3 tools/claude_asks.py set WS STEP done  --reply-file answer.md [--link https://...] [--finish]
  python3 tools/claude_asks.py set WS STEP needs --reply "Which supervisor: X or Y?"
  python3 tools/claude_asks.py set WS STEP failed --reply "Why it couldn't be done"

Statuses: working | done (answered) | needs (Hugh must decide or act) | failed.
Each write also records where Claude ran (askWhere): "online" on GitHub, else the PC's name; --where overrides it.
The apps show it as e.g. "Ran online, 22:03".
--finish also ticks the step off. --summary "..." adds a dated one-line update to the workstream's notes. Needs git access to the sync repo (clone at $HUB_SYNC_DIR or /home/user/personal-hub-sync; cloned if missing).
"""
import argparse, json, os, socket, subprocess, sys, time

REPO, PATH = 'hughw2003-afk/personal-hub-sync', 'hub-data.json'
# Works on a git clone of the sync repo (the cloud proxy only allows writes by git push).
DIR = os.environ.get('HUB_SYNC_DIR') or next((d for d in ('/home/user/personal-hub-sync', os.path.expanduser('~/personal-hub-sync'))
                                              if os.path.isdir(os.path.join(d, '.git'))), '/home/user/personal-hub-sync')


PC_NAMES = {'hugh': 'Hugh PC', 'desktop-qaarf02': 'laptop'}


def where_now():
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        return 'online'
    h = socket.gethostname().split('.')[0]
    return PC_NAMES.get(h.lower(), h or 'a PC')


def git(*args, check=True):
    r = subprocess.run(['git', '-C', DIR, *args], capture_output=True, text=True)
    if check and r.returncode:
        sys.exit(f'git {args[0]} failed: {r.stderr.strip()}')
    return r


def fetch():
    if not os.path.isdir(os.path.join(DIR, '.git')):
        r = subprocess.run(['git', 'clone', '-q', '--depth', '1', f'https://github.com/{REPO}', DIR], capture_output=True, text=True)
        if r.returncode:
            sys.exit(f'Could not clone {REPO}: {r.stderr.strip()}')
    git('fetch', '-q', '--depth', '1', 'origin', 'main')
    git('checkout', '-q', '-B', 'main', 'origin/main')
    git('reset', '-q', '--hard', 'origin/main')
    with open(os.path.join(DIR, PATH), encoding='utf-8') as f:
        return json.load(f), None


def cmd_list(_):
    d, _sha = fetch()
    out = []
    for w in d.get('workstreams', []):
        for s in w.get('steps', []):
            if s.get('ask') == 'queued':
                out.append({
                    'workstream_id': w['id'], 'step_id': s['id'], 'prompt': s.get('text', ''),
                    'sent_at': time.strftime('%Y-%m-%d %H:%M', time.gmtime((s.get('askAt') or 0) / 1000)) + ' UTC',
                    'previous_reply': s.get('reply'),
                    'workstream': {
                        'title': w.get('title'), 'status': w.get('status'), 'group': w.get('group'),
                        'version': w.get('version'), 'notes': w.get('notes'),
                        'files': w.get('files', []),
                        'other_steps': [{'text': x.get('text'), 'done': x.get('done', False)}
                                        for x in w.get('steps', []) if x['id'] != s['id']],
                        'open_tasks': [t.get('text') for t in d.get('tasks', [])
                                       if t.get('ws') == w['id'] and not t.get('done')],
                    }})
    print(json.dumps(out, indent=1, ensure_ascii=False))


def cmd_set(a):
    reply = a.reply
    if a.reply_file:
        reply = open(a.reply_file, encoding='utf-8').read().strip()
    for _ in range(5):
        d, sha = fetch()
        w = next((w for w in d.get('workstreams', []) if w.get('id') == a.ws), None)
        s = w and next((s for s in w.get('steps', []) if s.get('id') == a.step), None)
        if not s:
            sys.exit('That step is gone (Hugh removed it). Nothing written.')
        if s.get('ask') in ('', None):
            sys.exit('Hugh cancelled this request. Nothing written.')
        now = int(time.time() * 1000)
        s['ask'] = a.status
        s['replyAt'] = now
        s['askWhere'] = (a.where or where_now())[:40]
        if reply is not None:
            s['reply'] = reply[:20000]
        if a.link:
            s['askLink'] = a.link
        if a.finish:
            s['done'] = True
        if a.summary:
            line = '\u2726 ' + time.strftime('%d %b') + ': ' + a.summary.strip()[:200]
            w['notes'] = (w.get('notes') or '').rstrip() + ('\n' if w.get('notes') else '') + line
        w['updated'] = now
        w['_m'] = now
        d['savedAt'] = now
        with open(os.path.join(DIR, PATH), 'w', encoding='utf-8') as f:
            json.dump(d, f, ensure_ascii=False)
        git('-c', 'user.name=Claude', '-c', 'user.email=noreply@anthropic.com', 'commit', '-q', '-am', f'Claude: {a.status} on "{s.get("text", "")[:50]}"')
        if not git('push', '-q', 'origin', 'HEAD:main', check=False).returncode:
            print(f'Written: {a.status}')
            return
        time.sleep(3)  # someone synced first: start again from their copy
    sys.exit('The sync file kept changing. Try again.')


p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
sp = p.add_subparsers(dest='cmd', required=True)
sp.add_parser('list').set_defaults(fn=cmd_list)
s = sp.add_parser('set')
s.add_argument('ws'); s.add_argument('step')
s.add_argument('status', choices=['working', 'done', 'needs', 'failed'])
s.add_argument('--reply'); s.add_argument('--reply-file'); s.add_argument('--link')
s.add_argument('--finish', action='store_true')
s.add_argument('--where', help='where Claude ran, shown in the apps (default: online on GitHub, else this PC\'s name)')
s.add_argument('--summary', help='one line added to the workstream notes as a dated update')
s.set_defaults(fn=cmd_set)
a = p.parse_args()
a.fn(a)
