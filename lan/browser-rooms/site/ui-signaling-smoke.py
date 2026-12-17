"""Two UI contexts + real signaling + local WSS proxy; no game data.

Runs only in an isolated container. TLS certificate and fake media are test-only.
"""
import asyncio
import ssl
import subprocess
import threading
from aiohttp import ClientSession, WSMsgType, web
from playwright.sync_api import sync_playwright

signal=subprocess.Popen(['/signal','-listen','127.0.0.1:27100'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
loop=asyncio.new_event_loop()
ready=threading.Event()
state={}

async def proxy(request):
    client=web.WebSocketResponse()
    await client.prepare(request)
    async with ClientSession() as session:
        async with session.ws_connect('http://127.0.0.1:27100/ws',headers={'Origin':request.headers.get('Origin','')}) as upstream:
            async def relay(source,dest):
                async for msg in source:
                    if msg.type==WSMsgType.TEXT: await dest.send_str(msg.data)
                    elif msg.type==WSMsgType.BINARY: await dest.send_bytes(msg.data)
                    elif msg.type in (WSMsgType.ERROR,WSMsgType.CLOSE): break
            tasks=[asyncio.create_task(relay(client,upstream)),asyncio.create_task(relay(upstream,client))]
            _, pending=await asyncio.wait(tasks,return_when=asyncio.FIRST_COMPLETED)
            for task in pending: task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
    return client

async def start():
    app=web.Application()
    app.router.add_get('/ws',proxy)
    app.router.add_get('/webXash/',lambda request:web.FileResponse('/work/webXash/index.html'))
    app.router.add_static('/webXash/','/work/webXash',show_index=True)
    runner=web.AppRunner(app,access_log=None);await runner.setup()
    tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain('/cert.pem','/key.pem')
    await web.TCPSite(runner,'127.0.0.1',443,ssl_context=tls).start()
    state['runner']=runner;ready.set()

def serve():
    asyncio.set_event_loop(loop)
    loop.run_until_complete(start())
    loop.run_forever()
    loop.run_until_complete(state['runner'].cleanup())
    loop.close()

thread=threading.Thread(target=serve,daemon=True);thread.start()
try:
    if not ready.wait(10): raise RuntimeError('TLS proxy did not start')
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path='/opt/playwright/chromium-1248/chrome-linux64/chrome',headless=True,args=[
            '--no-sandbox','--disable-dev-shm-usage','--no-proxy-server','--ignore-certificate-errors',
            '--host-resolver-rules=MAP timaska20.github.io 127.0.0.1',
            '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--allow-loopback-in-peer-connection',
        ])
        contexts=[browser.new_context(),browser.new_context()]
        try:
            host,guest=[c.new_page() for c in contexts]
            errors=[]; diagnostics=[]
            for page in (host,guest):
                page.on('pageerror',lambda e: errors.append(str(e)))
                page.on('requestfailed',lambda req: diagnostics.append(f'{req.url}: {req.failure}'))
                page.goto('https://timaska20.github.io/webXash/',wait_until='load',timeout=30000)
                try:
                    page.get_by_text('Игра с друзьями',exact=True).wait_for(timeout=20000)
                    page.get_by_text('Список комнат обновлён.',exact=True).wait_for(timeout=20000)
                except Exception:
                    print('UI debug:',page.locator('body').inner_text()[:2000], 'errors:',errors, 'failed:',diagnostics, flush=True)
                    raise
                # Explicit fake media permission is used solely to work around
                # Chromium ICE candidate suppression in this isolated harness.
                page.evaluate("async () => {const s=await navigator.mediaDevices.getUserMedia({audio:true});s.getTracks().forEach(t=>t.stop())}")
            host.get_by_label('Ваше имя').fill('Host')
            host.get_by_label('Название новой комнаты').fill('Test room')
            host.get_by_role('button',name='Создать комнату').click()
            host.get_by_text('Комната создана.',exact=False).wait_for(timeout=20000)
            guest.get_by_role('button',name='Обновить').click()
            guest.get_by_text('Test room',exact=True).wait_for(timeout=20000)
            guest.get_by_label('Ваше имя').fill('Guest')
            guest.get_by_role('button',name='Войти',exact=True).click()
            guest.get_by_text('Связь с ведущим установлена.',exact=False).wait_for(timeout=40000)
            assert host.evaluate("window.__roomSession?.role")=='host'
            assert guest.evaluate("window.__roomSession?.role")=='guest'
            assert not errors,errors
            print('PASS real WSS signaling + two UI contexts: public auto-list, host create, guest refresh/join, guest peer-open',flush=True)
            print('Fake media permission and test TLS used; no Xash game or assets were loaded.',flush=True)
        finally:
            for c in contexts: c.close()
            browser.close()
finally:
    if ready.is_set(): loop.call_soon_threadsafe(loop.stop)
    thread.join(timeout=5)
    signal.terminate()
    try: signal.wait(timeout=5)
    except subprocess.TimeoutExpired: signal.kill();signal.wait()
