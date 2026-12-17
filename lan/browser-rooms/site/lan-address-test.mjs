import assert from 'node:assert/strict';
import {localSignalURL, validateSignalURL} from './webXash/session-adapter.mjs';
for (const [address, output] of [
 ['192.168.1.10:27100','ws://192.168.1.10:27100/ws'],
 [' 10.77.90.1:27100 ','ws://10.77.90.1:27100/ws'],
 ['172.16.0.1:27100','ws://172.16.0.1:27100/ws'],
 ['172.31.255.254:65535','ws://172.31.255.254:65535/ws'],
]) { assert.equal(localSignalURL(address),output); assert.equal(validateSignalURL(output).href,output); }
for (const address of ['', 'example.com:27100','8.8.8.8:27100','127.0.0.1:27100','172.15.0.1:27100','172.32.0.1:27100','192.169.1.2:27100','192.168.1.256:27100','192.168.01.1:27100','10.1.2.3:65536','10.1.2.3:0','10.1.2.3:80/path','user@10.1.2.3:80','10.1.2.3:80?x=1','10.1.2.3:80#foo','010.1.2.3:80','0x0a.1.2.3:80','10.1.2.3:080']) assert.throws(()=>localSignalURL(address),address);
for (const url of ['ws://example.com:27100/ws','ws://8.8.8.8:27100/ws','ws://10.1.2.3:27100/ws?x=1','ws://10.1.2.3:27100/other','ws://10.1.2.3:27100@8.8.8.8/ws','ws://010.1.2.3:80/ws']) assert.throws(()=>validateSignalURL(url),url);
console.log('PASS RFC1918 IPv4 and port validation');
