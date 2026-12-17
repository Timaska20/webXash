import http.server
import json
import os
import threading
from playwright.sync_api import sync_playwright

os.chdir('/work')
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',18898),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path='/opt/playwright/chromium-1248/chrome-linux64/chrome',headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
        page=browser.new_page(viewport={'width':1920,'height':1080})
        page.add_init_script("window.WEBXASH_ROOMS_SIGNAL_URL='wss://example.test/ws';")
        sockets=[]
        page.on('websocket',lambda ws:sockets.append(ws.url))
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto('http://127.0.0.1:18898/webXash/',wait_until='load',timeout=30000)
        page.get_by_text('Игра с друзьями',exact=True).wait_for(timeout=30000)
        page.get_by_text('Counter-Strike',exact=False).first.wait_for(timeout=30000)
        data=page.evaluate('''() => {
          const a=document.querySelector('#room-interface'), b=document.querySelector('.xash-settings');
          const r=x=>{const q=x.getBoundingClientRect();return {left:q.left,right:q.right,top:q.top,bottom:q.bottom}};
          return {room:r(a),settings:r(b),roomDisplay:getComputedStyle(a).display,gameText:b.innerText.slice(0,1500)};
        }''')
        assert data['roomDisplay'] != 'none', data
        assert data['settings']['right'] <= data['room']['left'], data
        page.wait_for_timeout(500)
        assert sockets == ['wss://example.test/ws'], sockets
        assert not errors, errors
        page.screenshot(path='/out/rooms-integrated-ui.png',timeout=30000)
        assert page.locator('[name="Multiplayer IP"]').is_visible()
        page.evaluate("document.body.classList.add('webxash-room-active')")
        assert not page.locator('[name="Multiplayer IP"]').is_visible()
        page.evaluate("document.body.classList.remove('webxash-room-active')")
        page.set_viewport_size({'width':1024,'height':768})
        page.wait_for_timeout(200)
        small=page.evaluate('''() => {
          const r=x=>{const q=x.getBoundingClientRect();return {left:q.left,right:q.right,top:q.top,bottom:q.bottom}};
          const button=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Open ZIP');
          return {room:r(document.querySelector('#room-interface')), button:r(button), display:getComputedStyle(button).display};
        }''')
        assert small['display'] != 'none' and small['button']['bottom'] <= 768 and small['button']['right'] <= small['room']['left'], small
        page.screenshot(path='/out/rooms-integrated-ui-small.png',timeout=30000)
        hidden=page.evaluate("() => {document.querySelector('.xash-settings').remove();return getComputedStyle(document.querySelector('#room-interface')).display}")
        assert hidden == 'none', hidden
        print('PASS Chromium: public room panel and game picker visible without overlap; one initial list request; panel hidden with game picker removed')
        print(json.dumps(data,ensure_ascii=False))
        browser.close()
finally:
    server.shutdown()
