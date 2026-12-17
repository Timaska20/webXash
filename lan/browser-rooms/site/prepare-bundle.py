#!/usr/bin/env python3
"""Build ONLY this isolated copy from verified Pages 9115fe4 artifacts."""
from pathlib import Path
import argparse
import hashlib
import json
import re
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
AUTHORING = HERE / 'webXash'
EXPECTED = 'b56290e46747e2cd3a0ea044436238d27d0af6011b2f8b94d56afc0d7fdaf112'
BASE = 'index-lan-b56290e467.js'

def digest(data): return hashlib.sha256(data).hexdigest()
def replaced(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f'expected exactly one source fragment: {old[:70]}')
    return source.replace(old, new, 1)
def named(prefix, suffix, data): return f'{prefix}-{digest(data)[:12]}{suffix}'

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--source',type=Path,required=True,help='Local checkout of Pages 9115fe4')
    ap.add_argument('--dest',type=Path,help='Optional existing clean Pages copy; must not be the source checkout')
    ap.add_argument('--signal-url',help='Optional WSS signaling endpoint; no credentials, query or fragment')
    args=ap.parse_args()
    source=args.source.resolve(strict=True)
    dest=(args.dest if args.dest is not None else AUTHORING).resolve(strict=True)
    if dest == source or source in dest.parents or dest in source.parents:
        raise ValueError('Destination must be separate from source checkout')
    config=''
    if args.signal_url is not None:
        parsed=urlsplit(args.signal_url)
        if (parsed.scheme != 'wss' or not parsed.hostname or parsed.username is not None or
            parsed.password is not None or parsed.query or parsed.fragment or
            any(ord(c) <= 32 or ord(c) == 127 for c in args.signal_url) or
            '?' in args.signal_url or '#' in args.signal_url or '\\' in args.signal_url or '%' in parsed.netloc):
            raise ValueError('signal URL must be WSS without credentials, whitespace, query or fragment')
        _ = parsed.port  # Reject malformed/out-of-range ports before writing output.
        # JSON encoding plus HTML escaping prevents a URL from closing the script tag.
        encoded=json.dumps(args.signal_url,ensure_ascii=True).replace('<','\\u003c').replace('>','\\u003e').replace('&','\\u0026')
        config=f'<script>window.WEBXASH_ROOMS_SIGNAL_URL={encoded};</script>\n'
    raw=(source/'assets'/BASE).read_bytes()
    if digest(raw)!=EXPECTED: raise ValueError('Source bundle SHA-256 does not match Pages 9115fe4')
    if args.dest is not None:
        if (dest/'index.html').read_bytes() != (source/'index.html').read_bytes() or digest((dest/'assets'/BASE).read_bytes()) != EXPECTED:
            raise ValueError('Explicit destination must be an untouched clean Pages copy')
        if any(dest.glob('room-*.mjs')) or any((dest/'assets').glob('index-room-*.js')) or any(dest.glob('rooms-*.css')):
            raise ValueError('Explicit destination already contains generated room outputs')
    s=raw.decode('utf-8')
    s=replaced(s,'if(t.multiplayerIP&&/\\d/.test(t.multiplayerIP))','if(!window.__roomSession&&t.multiplayerIP&&/\\d/.test(t.multiplayerIP))')
    s=replaced(s,'return await r.init(),r}async processFiles(', 'return window.__roomSession&&window.__roomSession.attachXash(r),await r.init(),window.__roomXash=r,r}async processFiles(')
    a='return t.enableConsole&&s.push(jc),t.enableCheats&&s.push("+sv_cheats","1"),t.selectedLocalFolder&&(s.push("-game"),s.push(t.selectedLocalFolder)),s}'
    b='return window.__roomSession&&window.__roomBuildArgs(t,s),t.enableConsole&&s.push(jc),t.enableCheats&&s.push("+sv_cheats","1"),t.selectedLocalFolder&&(s.push("-game"),s.push(t.selectedLocalFolder)),s}'
    s=replaced(s,a,b)
    bundle=s.encode();bundle_name=named('index-room','.js',bundle)
    outputs={f'assets/{bundle_name}':bundle}
    def module(filename,prefix,substitutions=()):
        data=(AUTHORING/filename).read_text(encoding='utf-8')
        for old,new in substitutions: data=replaced(data,old,new)
        raw=data.encode();name=named(prefix,'.mjs',raw);outputs[name]=raw;return name
    net=module('room-net.mjs','room-net')
    session=module('room-session.mjs','room-session',[("'./room-net.mjs'",repr('./'+net))])
    adapter=module('session-adapter.mjs','room-adapter',[("'./room-session.mjs'",repr('./'+session))])
    bridge=module('room-bridge.mjs','room-bridge',[("'./session-adapter.mjs'",repr('./'+adapter))])
    rooms=module('rooms.mjs','rooms')
    launch=module('room-launch.mjs','room-launch')
    boot=module('room-bootstrap.mjs','room-bootstrap',[("'./rooms.mjs'",repr('./'+rooms)),("'./room-bridge.mjs'",repr('./'+bridge)),("'./room-launch.mjs'",repr('./'+launch))])
    css=(AUTHORING/'rooms.css').read_bytes();css_name=named('rooms','.css',css);outputs[css_name]=css
    html=(source/'index.html').read_text(encoding='utf-8')
    html=replaced(html,BASE,bundle_name)
    html=replaced(html,'</head>',config+f'<script type="module" src="/webXash/{boot}"></script>\n<link rel="stylesheet" href="/webXash/{css_name}">\n</head>')
    html=replaced(html,'<div id="app"></div>','<div id="room-interface"></div>\n    <div id="app"></div>')
    outputs['index.html']=html.encode()
    for name,data in outputs.items():
        path=dest/name
        if path.exists() and name!='index.html' and path.read_bytes()!=data:
            raise ValueError(f'hash-named output collision: {path}')
    for name,data in outputs.items(): (dest/name).write_bytes(data)
    print(f'Prepared isolated bundle: {bundle_name}, bootstrap: {boot}; SHA256 {digest(bundle)}')

if __name__=='__main__': main()
