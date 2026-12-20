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
--finish also ticks the step off. --summary "..." adds a dated one-line update to the workstream's notes. Needs the GitHub CLI (gh) with access to the sync repo.
"""
import argparse, base64, json, subprocess, sys, time

REPO, PATH = 'hughw2003-afk/personal-hub-sync', 'hub-data.json'
API = f'repos/{REPO}/contents/{PATH}'


def gh(args, payload=None):
    r = subprocess.run(['gh', 'api', *args] + (['--input', '-'] if payload is not None else []),
                       input=json.dumps(payload) if payload is not None else None,
                       capture_output=True, text=True)
    return r.returncode, r.stdout, r.stderr


def fetch():
    code, out, err = gh([API])
    if code:
        sys.exit(f'Could not read {REPO}/{PATH}: {err.strip()}')
    j = json.loads(out)
    return json.loads(base64.b64decode(j['content']).decode('utf-8')), j['sha']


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
        body = {'message': f'Claude: {a.status} on "{s.get("text", "")[:50]}"',
                'content': base64.b64encode(json.dumps(d, ensure_ascii=False).encode('utf-8')).decode(),
                'sha': sha}
        code, out, err = gh(['-X', 'PUT', API], body)
        if not code:
            print(f'Written: {a.status}')
            return
        if '409' in err or '422' in err or 'does not match' in err:
            time.sleep(2)
            continue
        sys.exit(f'Could not write: {err.strip()}')
    sys.exit('The sync file kept changing. Try again.')


p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
sp = p.add_subparsers(dest='cmd', required=True)
sp.add_parser('list').set_defaults(fn=cmd_list)
s = sp.add_parser('set')
s.add_argument('ws'); s.add_argument('step')
s.add_argument('status', choices=['working', 'done', 'needs', 'failed'])
s.add_argument('--reply'); s.add_argument('--reply-file'); s.add_argument('--link')
s.add_argument('--finish', action='store_true')
s.add_argument('--summary', help='one line added to the workstream notes as a dated update')
s.set_defaults(fn=cmd_set)
a = p.parse_args()
a.fn(a)
