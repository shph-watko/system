import html from "./app.html";
import { connect } from "cloudflare:sockets";

const APP_NAME = "ORmorstore";

const SERVICE_WORKER_SOURCE = String.raw`const APP_ICON="/assets/icons/icon-192.png?v=20261202";
self.addEventListener("install",event=>{self.skipWaiting()});
self.addEventListener("activate",event=>{event.waitUntil(self.clients.claim())});
self.addEventListener("push",event=>{
 let data={title:"ORmorstore",body:"มีการอัปเดตใหม่จากร้าน",url:"/notifications"};
 try{if(event.data)data={...data,...event.data.json()}}catch{try{data.body=event.data.text()}catch{}}
 event.waitUntil(self.registration.showNotification(data.title||"ORmorstore",{
  body:data.body||"มีการอัปเดตใหม่",
  icon:APP_ICON,
  badge:APP_ICON,
  tag:data.tag||"ormorstore-notification",
  renotify:true,
  data:{url:data.url||"/notifications"}
 }));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||"/notifications",self.location.origin).href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){if(client.url.startsWith(self.location.origin)){await client.focus();if("navigate" in client)await client.navigate(target);return;}}
  await self.clients.openWindow(target);
 })());
});`;
const PWA_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="116" fill="#eaf4f8"/><rect x="92" y="92" width="328" height="328" rx="80" fill="#a9cddd"/><path d="M150 205 256 145l106 60v117L256 382 150 322z" fill="#fffaf0" stroke="#557f99" stroke-width="16" stroke-linejoin="round"/><path d="m150 205 106 62 106-62M256 267v115" fill="none" stroke="#557f99" stroke-width="16" stroke-linejoin="round"/><path d="m211 177 45-26 46 26" fill="none" stroke="#8eafc0" stroke-width="12" stroke-linecap="round"/></svg>`;


const DAY = 86400000;
const enc = new TextEncoder();
const dec = new TextDecoder();

function id() { return crypto.randomUUID(); }
function rand(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2,"0")).join(""); }
async function hash(v) { const b = await crypto.subtle.digest("SHA-256", enc.encode(v)); return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2,"0")).join(""); }
function parseCookies(s) { const out = {}; (s || "").split(";").forEach(v => { const i=v.indexOf("="); if(i>0) out[v.slice(0,i).trim()] = decodeURIComponent(v.slice(i+1).trim()); }); return out; }
function cookie(name,value,options) { const o=options||{}; return name+"="+encodeURIComponent(value)+"; Path=/; SameSite=Lax"+(o.httpOnly?"; HttpOnly":"")+(o.secure?"; Secure":"")+(o.maxAge!==undefined?"; Max-Age="+o.maxAge:""); }
function response(req,data,status,extra) {
  const h = new Headers(extra || {});
  h.set("Content-Type","application/json; charset=utf-8");
  h.set("Cache-Control","no-store");
  const origin = req.headers.get("Origin");
  if (origin && origin === new URL(req.url).origin) { h.set("Access-Control-Allow-Origin",origin); h.set("Access-Control-Allow-Credentials","true"); h.set("Vary","Origin"); }
  return new Response(JSON.stringify(data),{status:status||200,headers:h});
}
function fail(req,status) { return response(req,{error:"เกิดข้อผิดพลาด ไม่สามารถทำรายการได้"},status||400); }
async function bodyJson(req) { try { return await req.json(); } catch { return {}; } }
async function all(env,sql,...p) { const r=await env.DB.prepare(sql).bind(...p).all(); return r.results||[]; }
async function one(env,sql,...p) { return await env.DB.prepare(sql).bind(...p).first(); }
async function run(env,sql,...p) { return await env.DB.prepare(sql).bind(...p).run(); }
function csv(v) { return String(v||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean); }
function isOwner(user,env) { return !!user && (user.role==="owner" || user.role==="admin" || csv(env.ADMIN_EMAILS).includes(String(user.email||"").toLowerCase())); }
function isStaff(user,env) { return !!user && (["owner","admin","finance","game_operator","support","products"].includes(user.role) || isOwner(user,env)); }
function can(user,section,env) {
  if (isOwner(user,env) || user?.role==="admin") return true;
  const map={dashboard:["finance","game_operator","support","products"],payments:["finance"],credits:["finance"],withdrawals:["finance"],commissions:["finance"],reports:["finance"],games:["game_operator"],orders:["game_operator","support","finance"],members:["support"],support:["support"],products:["products"],options:["products"],stock:["products"],categories:["products"],announcements:["support"],files:["products","support"]};
  return (map[section]||[]).includes(user?.role);
}
async function currentUser(req,env) {
  const token=parseCookies(req.headers.get("Cookie")).orm_session;
  if(!token) return null;
  const row=await one(env,"SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?",await hash(token),new Date().toISOString());
  return row && row.status==="active" ? row : null;
}
async function requireUser(req,env) { const u=await currentUser(req,env); return u; }
async function audit(env,actor,action,entity,entityId,details) {
  try { await run(env,"INSERT INTO audit_logs(id,actor_id,action,entity,entity_id,details_json) VALUES(?,?,?,?,?,?)",id(),actor?.id||null,action,entity,entityId||null,JSON.stringify(details||{})); } catch {}
}
function safeFileName(v) { return String(v||"file").replace(/[\\\/\r\n"]/g,"_").slice(0,180); }
function jsonParse(v,fallback) { try { return JSON.parse(v||""); } catch { return fallback; } }
function slugify(v) {
  const s=String(v||"").toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"");
  return (s||"announcement")+"-"+rand(3);
}
function sanitizeHtml(s) {
 let v=String(s||"").replace(/<!--[\s\S]*?-->/g,"");
 v=v.replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|svg|math|video|audio|source|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,"");
 v=v.replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|svg|math|video|audio|source|link|meta)[^>]*\/?\s*>/gi,"");
 v=v.replace(/<\s*([a-z0-9-]+)([^>]*)>/gi,(m,tag,attrs)=>{
 tag=tag.toLowerCase();const allow=["p","div","span","section","article","header","footer","h1","h2","h3","h4","h5","h6","strong","b","em","i","u","s","small","mark","sub","sup","ul","ol","li","dl","dt","dd","blockquote","pre","code","br","hr","a","img","figure","figcaption","table","thead","tbody","tfoot","tr","th","td"];if(!allow.includes(tag))return "";
 const styles=["color","background-color","font-size","font-weight","font-style","text-align","text-decoration","line-height","letter-spacing","margin","margin-top","margin-right","margin-bottom","margin-left","padding","padding-top","padding-right","padding-bottom","padding-left","border","border-top","border-right","border-bottom","border-left","border-radius","width","height","max-width","min-width","vertical-align","white-space","border-collapse","list-style-type"];
 let a="";const re=/\s+(style|href|src|alt|title|target|rel|class|colspan|rowspan|width|height)\s*=\s*("[^"]*"|'[^']*')/gi;let x;while((x=re.exec(attrs))!==null){const k=x[1].toLowerCase(),val=x[2].slice(1,-1).trim();if(k==="style"){const clean=val.split(";").map(rule=>{const i=rule.indexOf(":");if(i<1)return "";const p=rule.slice(0,i).trim().toLowerCase(),z=rule.slice(i+1).trim();return styles.includes(p)&&z&&!/(url\s*\(|expression|javascript:|@import|behavior|binding|[<>])/i.test(z)?p+":"+z:""}).filter(Boolean).join(";");if(clean)a+=" style="+JSON.stringify(clean)}else if(k==="href"||k==="src"){const ok=k==="href"?/^(https?:\/\/|\/api\/files\/|mailto:|tel:|#)/i.test(val):/^(https?:\/\/|\/api\/files\/)/i.test(val);if(ok)a+=" "+k+"="+JSON.stringify(val)}else if(k==="target"){if(val==="_blank")a+=' target="_blank"'}else if(["alt","title","rel","class","colspan","rowspan","width","height"].includes(k))a+=" "+k+"="+JSON.stringify(val)}
 if(tag==="a"&&/target="_blank"/.test(a))a+=' rel="noopener noreferrer"';return "<"+tag+a+">";
 });
 v=v.replace(/<\/\s*([a-z0-9-]+)\s*>/gi,(m,t)=>["p","div","span","section","article","header","footer","h1","h2","h3","h4","h5","h6","strong","b","em","i","u","s","small","mark","sub","sup","ul","ol","li","dl","dt","dd","blockquote","pre","code","a","figure","figcaption","table","thead","tbody","tfoot","tr","th","td"].includes(t.toLowerCase())?"</"+t.toLowerCase()+">":"");
 return v;
}
function tlv(tag,value) { const s=String(value); return tag+String(s.length).padStart(2,"0")+s; }
function crc16(s) {
  let crc=0xFFFF;
  for(let i=0;i<s.length;i++){ crc ^= s.charCodeAt(i)<<8; for(let j=0;j<8;j++) crc=(crc&0x8000)?((crc<<1)^0x1021):(crc<<1); }
  return (crc&0xFFFF).toString(16).toUpperCase().padStart(4,"0");
}
function promptpayPayload(raw,amount,ref) {
  let target=String(raw||"").replace(/[^0-9]/g,"");
  let targetTag="02";
  if(target.length===10 && target.startsWith("0")) { target="0066"+target.slice(1); targetTag="01"; }
  if(target.length!==13) return "";
  const merchant=tlv("00","A000000677010111")+tlv(targetTag,target);
  let p=tlv("00","01")+tlv("01","12")+tlv("29",merchant)+tlv("52","0000")+tlv("53","764")+tlv("54",Number(amount).toFixed(2))+tlv("58","TH")+tlv("62",tlv("05",String(ref).slice(0,25)))+"6304";
  return p+crc16(p);
}
async function b64Utf8(s) {
  const bytes=enc.encode(s); let binary="";
  for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,Math.min(i+8192,bytes.length)));
  return btoa(binary);
}
async function smtpSend(env,to,subject,content) {
  if(!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) return "not_configured";
  let stage="connect",socket=null,reader=null,writer=null,pending="";
  async function readReply() {
    const lines=[];
    while(true) {
      const part=await reader.read();
      if(part.done) throw new Error("connection closed");
      pending+=dec.decode(part.value,{stream:true});
      let pos;
      while((pos=pending.indexOf("\n"))>=0) {
        const line=pending.slice(0,pos).replace(/\r$/,"");
        pending=pending.slice(pos+1);lines.push(line);
        if(/^\d{3} /.test(line)) return lines.join("\n");
      }
    }
  }
  async function command(value,label) {
    stage=label;
    await writer.write(enc.encode(value+"\r\n"));
    const reply=await readReply(),last=reply.split("\n").slice(-1)[0];
    if(!/^[23]\d\d[ -]/.test(last)) throw new Error(label+": "+String(last).slice(0,180));
    return reply;
  }
  try {
    stage="connect";
    socket=connect({hostname:"smtp.gmail.com",port:465},{secureTransport:"on"});
    reader=socket.readable.getReader();writer=socket.writable.getWriter();
    stage="server greeting";
    const greeting=await readReply();
    if(!/^220[ -]/m.test(greeting)) throw new Error("server greeting rejected: "+greeting.slice(0,160));
    await command("EHLO ormorstore.app","EHLO");
    await command("AUTH LOGIN","SMTP authentication start");
    await command(await b64Utf8(env.GMAIL_USER),"SMTP username authentication");
    await command(await b64Utf8(String(env.GMAIL_APP_PASSWORD).replace(/\s/g,"")),"SMTP app-password authentication");
    await command("MAIL FROM:<"+env.GMAIL_USER+">","sender verification");
    await command("RCPT TO:<"+String(to).replace(/[<>\r\n]/g,"")+">","recipient verification");
    await command("DATA","message submission");
    const encodedSubject="=?UTF-8?B?"+await b64Utf8(subject)+"?=";
    const body=await b64Utf8(content);
    const folded=body.match(/.{1,76}/g)?.join("\r\n")||"";
    const message="From: "+APP_NAME+" <"+env.GMAIL_USER+">\r\nTo: "+to+"\r\nSubject: "+encodedSubject+"\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"+folded+"\r\n.";
    stage="message acceptance";
    await writer.write(enc.encode(message+"\r\n"));
    const reply=await readReply(),last=reply.split("\n").slice(-1)[0];
    if(!/^250 /.test(last)) throw new Error("message not accepted: "+String(last).slice(0,180));
    try { await command("QUIT","SMTP disconnect"); } catch {}
    return "sent";
  } catch(error) {
    throw new Error("Gmail SMTP / "+stage+": "+String(error?.message||error).slice(0,220));
  } finally {
    try { if(writer) await writer.close(); } catch {}
    try { if(socket) await socket.close(); } catch {}
  }
}
function mailHtml(title,message,orderNo) {
  return '<div style="font-family:Arial,sans-serif;background:#f1f7fa;padding:28px;color:#31475a"><div style="max-width:560px;margin:auto;background:#fffdf7;border-radius:20px;padding:30px"><div style="font-weight:800;color:#5f879f;font-size:21px">ORmorstore</div><h2 style="color:#39576e">'+String(title).replace(/[<>]/g,"")+'</h2><p style="line-height:1.8">'+String(message).replace(/[<>]/g,"")+'</p>'+(orderNo?'<p style="padding:12px;background:#edf5f8;border-radius:10px">เลขคำสั่งซื้อ: <b>'+orderNo+'</b></p>':'')+'<p style="color:#8397a5;font-size:12px">ขอบคุณที่ใช้บริการ ORmorstore</p></div></div>';
}
function stripHtmlForEmail(value) {
  return String(value||"").replace(/<\/p>/gi,"\n").replace(/<br\s*\/?>/gi,"\n").replace(/<[^>]+>/g," ").replace(/&nbsp;/g," ").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/\s{3,}/g,"\n\n").trim();
}
async function deliverEmail(env,to,subject,html) {
  if(!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) {
    return {status:"not_configured",provider:"gmail_smtp",error:"ยังไม่ได้ตั้งค่า Gmail และรหัสแอป"};
  }
  try {
    return {status:await smtpSend(env,to,subject,html),provider:"gmail_smtp",error:""};
  } catch(error) {
    return {
      status:"failed",
      provider:"gmail_smtp",
      error:String(error?.message||error).slice(0,500)||"ไม่สามารถส่งอีเมลผ่าน Gmail ได้"
    };
  }
}
function sendMailLater(env,ctx,to,subject,message,orderNo,userId) {
  if(!to) return;
  ctx.waitUntil((async()=>{
    let result={status:"failed",error:"ไม่ทราบสาเหตุ"},mailSubject=subject;
    try {
      const row=await one(env,"SELECT value_json FROM settings WHERE key='email_templates'");
      const t=jsonParse(row?.value_json,{});
      mailSubject=String(t.subject||"{{subject}}").replace(/\{\{subject\}\}/g,subject).slice(0,180);
      const content=String(t.body||"{{message}}").replace(/\{\{subject\}\}/g,subject).replace(/\{\{message\}\}/g,message).replace(/\{\{order_no\}\}/g,orderNo||"");
      result=await deliverEmail(env,to,mailSubject,mailHtml(subject,content,orderNo));
    } catch(error) { result={status:"failed",error:String(error?.message||error).slice(0,500)}; }
    try { await run(env,"INSERT INTO email_logs(id,to_email,subject,status,error) VALUES(?,?,?,?,?)",id(),to,mailSubject,result.status,result.error||""); } catch {}
  })());
}
function bytesToB64Url(bytes) {
  let binary="";
  for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,Math.min(i+8192,bytes.length)));
  return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function b64UrlToBytes(value) {
  const raw=String(value||"").replace(/-/g,"+").replace(/_/g,"/");
  const binary=atob(raw+"=".repeat((4-raw.length%4)%4));
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}
function joinBytes(...parts) {
  const size=parts.reduce((n,p)=>n+p.length,0), out=new Uint8Array(size);
  let offset=0; for(const p of parts){out.set(p,offset);offset+=p.length;} return out;
}
async function hkdfBits(ikm,salt,info,length) {
  const key=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info},key,length*8));
}
async function vapidJwt(env,endpoint) {
  if(!env.VAPID_KEY || !env.VAPID_PUBLIC_KEY) throw new Error("push_not_configured");
  const head=bytesToB64Url(enc.encode(JSON.stringify({typ:"JWT",alg:"ES256"})));
  const claims=bytesToB64Url(enc.encode(JSON.stringify({
    aud:new URL(endpoint).origin,
    exp:Math.floor(Date.now()/1000)+12*60*60,
    sub:env.VAPID_SUBJECT||"https://system.hr-phonixcenter.workers.dev"
  })));
  const input=head+"."+claims;
  const signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},env.VAPID_KEY,enc.encode(input)));
  return input+"."+bytesToB64Url(signature);
}
async function encryptWebPush(subscription,payload) {
  const clientPublic=b64UrlToBytes(subscription.p256dh), authSecret=b64UrlToBytes(subscription.auth);
  if(clientPublic.length!==65 || authSecret.length!==16) throw new Error("invalid_push_keys");
  const uaKey=await crypto.subtle.importKey("raw",clientPublic,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const serverPair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const serverPublic=new Uint8Array(await crypto.subtle.exportKey("raw",serverPair.publicKey));
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:uaKey},serverPair.privateKey,256));
  const keyInfo=joinBytes(enc.encode("WebPush: info\0"),clientPublic,serverPublic);
  const ikm=await hkdfBits(shared,authSecret,keyInfo,32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const cek=await hkdfBits(ikm,salt,enc.encode("Content-Encoding: aes128gcm\0"),16);
  const nonce=await hkdfBits(ikm,salt,enc.encode("Content-Encoding: nonce\0"),12);
  const aes=await crypto.subtle.importKey("raw",cek,{name:"AES-GCM"},false,["encrypt"]);
  const message=joinBytes(enc.encode(JSON.stringify(payload)),new Uint8Array([2]));
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,tagLength:128},aes,message));
  const header=new Uint8Array(21+serverPublic.length);
  header.set(salt,0);
  header.set(new Uint8Array([0,0,16,0]),16); // record size = 4096
  header[20]=serverPublic.length;
  header.set(serverPublic,21);
  return joinBytes(header,cipher);
}
async function sendPushRow(env,row,payload) {
  try {
    const jwt=await vapidJwt(env,row.endpoint);
    const body=await encryptWebPush({p256dh:row.p256dh,auth:row.auth},payload);
    const res=await fetch(row.endpoint,{
      method:"POST",
      headers:{
        "Authorization":"vapid t="+jwt+", k="+env.VAPID_PUBLIC_KEY,
        "Content-Encoding":"aes128gcm",
        "Content-Type":"application/octet-stream",
        "TTL":"86400",
        "Urgency":"high"
      },
      body
    });
    if(res.status===404 || res.status===410) {
      await run(env,"DELETE FROM push_subscriptions WHERE id=?",row.id);
      return false;
    }
    return res.status>=200 && res.status<300;
  } catch { return false; }
}
async function pushRows(env,rows,payload) {
  for(let i=0;i<rows.length;i+=15) {
    await Promise.all(rows.slice(i,i+15).map(row=>sendPushRow(env,row,payload)));
  }
}
function pushPayload(title,message,link,tag) {
  return {title:String(title||"ORmorstore").slice(0,100),body:String(message||"").slice(0,300),url:String(link||"/notifications"),tag:String(tag||"ormorstore-"+Date.now()).slice(0,100)};
}
function pushToUser(env,userId,payload) {
  return all(env,"SELECT id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_id=?",userId).then(rows=>pushRows(env,rows,payload));
}
function pushToAll(env,payload) {
  return all(env,"SELECT s.id,s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE u.status='active'").then(rows=>pushRows(env,rows,payload));
}
function pushToOwners(env,payload) {
  return all(env,"SELECT s.id,s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE u.status='active' AND u.role IN ('owner','admin')").then(rows=>pushRows(env,rows,payload));
}
function pushToAgents(env,payload) {
  return all(env,"SELECT s.id,s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN users u ON u.id=s.user_id JOIN agents a ON a.user_id=u.id WHERE u.status='active' AND a.status='approved'").then(rows=>pushRows(env,rows,payload));
}
function pushToRole(env,role,payload) {
  return all(env,"SELECT s.id,s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE u.status='active' AND u.role=?",role).then(rows=>pushRows(env,rows,payload));
}
async function broadcastNotification(env,ctx,title,message,link) {
  await run(env,"INSERT INTO notifications(id,target_role,title,message,link) VALUES(?,?,?,?,?)",id(),"all",title,message,link||"/notifications");
  const recipients=await all(env,"SELECT email FROM users WHERE status='active' AND email IS NOT NULL AND email<>''");
  for(const recipient of recipients) sendMailLater(env,ctx,recipient.email,title,message,"",null);
  ctx.waitUntil(pushToAll(env,pushPayload(title,message,link)).catch(()=>{}));
}

function discordWebhookUrl(env){
  const raw=String(env.DISCORD_WEBHOOK_URL||'').trim();
  if(!raw) return null;
  let url; try{url=new URL(raw)}catch{return null}
  if(url.protocol!=='https:' || !['discord.com','discordapp.com'].includes(url.hostname) || !/^\/api\/webhooks\/\d+\/[^/]+$/.test(url.pathname)) return null;
  url.searchParams.set('wait','true');
  url.searchParams.set('with_components','true');
  return url;
}
async function sendDiscordWebhook(env,payload){
  const url=discordWebhookUrl(env);
  if(!url) throw new Error(env.DISCORD_WEBHOOK_URL?'รูปแบบ Discord Webhook URL ไม่ถูกต้อง':'ยังไม่ได้ตั้งค่า Discord Webhook');
  const response=await fetch(url.toString(),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,allowed_mentions:{parse:[]}})});
  const body=await response.text();
  if(!response.ok) throw new Error('Discord ตอบกลับ HTTP '+response.status+': '+body.slice(0,250));
  return {success:true,status:response.status};
}
function notifyDiscordNewOrder(env,ctx,order){
  if(!env.DISCORD_WEBHOOK_URL) return;
  const items=Array.isArray(order.items)?order.items:[];
  const fields=[
    {name:'ลูกค้า',value:String(order.user?.name||'สมาชิก').slice(0,150)+'\n'+String(order.user?.email||'').slice(0,180),inline:true},
    {name:'ยอดรวม',value:'฿'+Number(order.total||0).toFixed(2),inline:true},
    {name:'การชำระเงิน',value:order.paymentMethod==='credits'?'ชำระด้วยเครดิตแล้ว':'รอชำระผ่านพร้อมเพย์',inline:true}
  ];
  let includedItems=0,remainingEmbedChars=5200;
  for(let index=0;index<items.length && includedItems<20 && fields.length<24 && remainingEmbedChars>100;index++){
    const item=items[index];
    const answers=Object.entries(item.entered||{})
      .filter(([key,value])=>key!=='__labels' && value!==null && value!==undefined && String(value).trim()!=='')
      .map(([key,value])=>String((item.fieldLabels||{})[key]||key)+': '+String(value).replace(/@/g,'@\u200b').slice(0,220));
    const details=[
      item.optionName?'ตัวเลือก: '+String(item.optionName):'',
      'จำนวน: '+Number(item.qty||1)+' · ยอด: ฿'+Number(item.amount||0).toFixed(2),
      answers.length?'ข้อมูลสำหรับดำเนินการ:\n'+answers.join('\n'):'ไม่มีข้อมูลเพิ่มเติมที่ลูกค้ากรอก'
    ].filter(Boolean).join('\n');
    const fieldName='สินค้า '+(index+1)+' · '+String(item.p?.name||'สินค้า').slice(0,180);
    const allowedValueLength=Math.max(0,Math.min(1024,remainingEmbedChars-fieldName.length-8));
    if(allowedValueLength<60) break;
    const value=details.slice(0,allowedValueLength);
    fields.push({name:fieldName,value,inline:false});
    remainingEmbedChars-=fieldName.length+value.length;
    includedItems++;
  }
  if(includedItems<items.length && fields.length<25 && remainingEmbedChars>100){
    fields.push({name:'ข้อมูลเพิ่มเติม',value:'ยังมีสินค้าอีก '+(items.length-includedItems)+' รายการ หรือข้อมูลยาวเกินขีดจำกัดของ Discord · เปิดดูรายละเอียดทั้งหมดในหน้าจัดการคำสั่งซื้อ',inline:false});
  }
  const embed={
    title:'🛒 มีคำสั่งซื้อสินค้าใหม่',
    description:'เลขคำสั่งซื้อ **'+String(order.orderNo||'-')+'**',
    color:0x5B879E,
    fields,
    footer:{text:'ORmorstore · แจ้งเตือนคำสั่งซื้อ'},
    timestamp:new Date().toISOString()
  };
  const adminUrl='https://ormorstore.mywebapp.website/admin/orders/'+encodeURIComponent(String(order.id||''));
  const components=order.id?[{type:1,components:[{type:2,style:5,label:'อัปเดทสถานะ',url:adminUrl}]}]:[];
  ctx.waitUntil(sendDiscordWebhook(env,{username:'ORmorstore',content:'มีคำสั่งซื้อสินค้าใหม่ · '+String(order.orderNo||''),embeds:[embed],...(components.length?{components}:{})}).catch(error=>console.error('Discord order notification failed',String(error?.message||error).slice(0,300))));
}
function notify(env,ctx,userId,title,message,link,subject) {
  const job=(async()=>{
    if(userId) {
      await run(env,"INSERT INTO notifications(id,user_id,title,message,link) VALUES(?,?,?,?,?)",id(),userId,title,message,link||"");
      const u=await one(env,"SELECT email FROM users WHERE id=?",userId);
      if(u?.email) sendMailLater(env,ctx,u.email,subject||title,message,"",userId);
      await pushToUser(env,userId,pushPayload(title,message,link));
      return;
    }
    await run(env,"INSERT INTO notifications(id,target_role,title,message,link) VALUES(?,?,?,?,?)",id(),"owner",title,message,link||"");
    const owners=await all(env,"SELECT email FROM users WHERE role IN ('owner','admin') AND status='active'");
    for(const o of owners) sendMailLater(env,ctx,o.email,subject||title,message,"",null);
    await pushToOwners(env,pushPayload(title,message,link));
  })();
  ctx.waitUntil(job.catch(()=>{}));
}
async function authStart(req,env) {
  if(!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return new Response("เกิดข้อผิดพลาด ไม่สามารถทำรายการได้",{status:503});
  const state=rand(24), origin=new URL(req.url).origin;
  const redirect=origin+"/auth/callback";
  const u=new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id",env.GOOGLE_CLIENT_ID); u.searchParams.set("redirect_uri",redirect);
  u.searchParams.set("response_type","code"); u.searchParams.set("scope","openid email profile");
  u.searchParams.set("state",state); u.searchParams.set("prompt","select_account");
  return new Response(null,{status:302,headers:{Location:u.toString(),"Set-Cookie":cookie("orm_oauth_state",state,{httpOnly:true,secure:new URL(req.url).protocol==="https:",maxAge:600})}});
}
async function authCallback(req,env,ctx) {
  const url=new URL(req.url), got=url.searchParams.get("state"), code=url.searchParams.get("code");
  const saved=parseCookies(req.headers.get("Cookie")).orm_oauth_state;
  const clear=cookie("orm_oauth_state","",{httpOnly:true,secure:url.protocol==="https:",maxAge:0});
  if(!got || !saved || got!==saved || !code) return new Response("เข้าสู่ระบบไม่สำเร็จ",{status:400,headers:{"Set-Cookie":clear}});
  try {
    const redirect=url.origin+"/auth/callback";
    const form=new URLSearchParams({code,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:redirect,grant_type:"authorization_code"});
    const tokenRes=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:form});
    if(!tokenRes.ok) throw new Error("oauth");
    const token=await tokenRes.json();
    const infoRes=await fetch("https://oauth2.googleapis.com/tokeninfo?id_token="+encodeURIComponent(token.id_token||""));
    if(!infoRes.ok) throw new Error("identity");
    const info=await infoRes.json();
    if(info.aud!==env.GOOGLE_CLIENT_ID || !["accounts.google.com","https://accounts.google.com"].includes(info.iss) || info.email_verified!=="true" || Number(info.exp)*1000<Date.now()) throw new Error("invalid");
    const profileRes=await fetch("https://www.googleapis.com/oauth2/v3/userinfo",{headers:{Authorization:"Bearer "+token.access_token}});
    if(!profileRes.ok) throw new Error("profile");
    const profile=await profileRes.json();
    const email=String(profile.email||info.email||"").toLowerCase();
    if(!email || !profile.sub) throw new Error("profile");
    let isNewUser=false;
    let user=await one(env,"SELECT * FROM users WHERE google_sub=?",profile.sub);
    const admin=csv(env.ADMIN_EMAILS).includes(email);
    if(user) {
      const role=admin?"owner":user.role;
      await run(env,"UPDATE users SET email=?,name=?,avatar_url=?,role=?,last_login_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?",email,profile.name||user.name,profile.picture||user.avatar_url||"",role,user.id);
      user=await one(env,"SELECT * FROM users WHERE id=?",user.id);
    } else {
      isNewUser=true;
      const regRow=await one(env,"SELECT value_json FROM settings WHERE key='storefront'");
      const reg=jsonParse(regRow?.value_json,{allow_registration:true});
      if(reg.allow_registration===false) throw new Error("registration_closed");
      const uid=id();
      await run(env,"INSERT INTO users(id,google_sub,email,name,avatar_url,role,last_login_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)",uid,profile.sub,email,profile.name||"สมาชิก",profile.picture||"",admin?"owner":"member");
      user=await one(env,"SELECT * FROM users WHERE id=?",uid);
      if(!admin) notify(env,ctx,null,"มีสมาชิกใหม่","สมาชิกใหม่สมัครเข้า ORmorstore: "+user.name+" ("+user.email+")","/admin/members","สมาชิกใหม่");
    }
    if(user.status!=="active") throw new Error("inactive");
    const session=rand(32), expires=new Date(Date.now()+30*DAY).toISOString();
    await run(env,"INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)",await hash(session),user.id,expires);
    const headers=new Headers({Location:url.origin+(isNewUser?"/?welcomePush=1":"/")});
    headers.append("Set-Cookie",cookie("orm_session",session,{httpOnly:true,secure:url.protocol==="https:",maxAge:30*86400}));
    headers.append("Set-Cookie",clear);
    headers.append("Set-Cookie",cookie("orm_csrf",rand(18),{secure:url.protocol==="https:",maxAge:30*86400}));
    return new Response(null,{status:302,headers});
  } catch {
    return new Response("เข้าสู่ระบบไม่สำเร็จ กรุณาลองอีกครั้ง",{status:400,headers:{"Set-Cookie":clear,"Location":url.origin+"/"}});
  }
}
async function getFile(env,fileId,user,inline,announcementId) {
  const f=await one(env,"SELECT * FROM files WHERE id=?",fileId);
  if(!f) return null;
  let allowed=!!user && (user.id===f.owner_id || isStaff(user,env));
  if(!allowed) {
    const anns=await all(env,"SELECT id,attachments_json FROM announcements WHERE status='published'");
    allowed=anns.some(a=>jsonParse(a.attachments_json,[]).some(x=>x.id===fileId));
  }
  if(!allowed) {
    const products=await all(env,"SELECT id,images_json FROM products WHERE status='active'");
    const publicFileUrl="/api/files/"+fileId;
    allowed=products.some(p=>jsonParse(p.images_json,[]).some(x=>x?.id===fileId || x===publicFileUrl || x?.url===publicFileUrl));
  }
  if(!allowed && user) {
    const proofs=await all(env,"SELECT w.proof_key,a.user_id FROM withdrawals w JOIN agents a ON a.id=w.agent_id WHERE w.proof_key IS NOT NULL");
    allowed=proofs.some(x=>x.proof_key===fileId && x.user_id===user.id);
  }
  if(!allowed && user) {
    const products=await all(env,"SELECT DISTINCT p.delivery_files_json FROM products p JOIN order_items oi ON oi.product_id=p.id JOIN orders o ON o.id=oi.order_id WHERE o.user_id=? AND o.payment_status='paid' AND o.status IN ('delivered','completed')",user.id);
    allowed=products.some(p=>jsonParse(p.delivery_files_json,[]).some(x=>x.id===fileId));
  }
  if(!allowed) {
    const storeRow=await one(env,"SELECT value_json FROM settings WHERE key='storefront'");
    allowed=jsonParse(storeRow?.value_json,{}).banners?.some(x=>x.id===fileId)===true;
  }
  if(!allowed) return null;
  const obj=await env.FILES.get(f.object_key);
  if(!obj) return null;
  const headers=new Headers();
  const ct=f.content_type||"application/octet-stream";
  headers.set("Content-Type",ct);
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("Cache-Control","private, no-store");
  headers.set("Content-Disposition",(inline && (ct==="application/pdf" || ct.startsWith("image/"))?"inline":"attachment")+'; filename="'+safeFileName(f.original_name)+'"');
  return new Response(obj.body,{headers});
}
async function upload(env,file,owner) {
  if(!file || !file.name) throw new Error("file");
  const max=Number(env.MAX_UPLOAD_MB||25)*1024*1024;
  if(file.size>max) throw new Error("size");
  const fileId=id(), key="uploads/"+new Date().toISOString().slice(0,10)+"/"+fileId+"/"+safeFileName(file.name);
  await env.FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type||"application/octet-stream",cacheControl:"private, max-age=0"}});
  await run(env,"INSERT INTO files(id,owner_id,object_key,original_name,content_type,size) VALUES(?,?,?,?,?,?)",fileId,owner?.id||null,key,file.name,file.type||"application/octet-stream",file.size);
  return {id:fileId,name:file.name,type:file.type||"application/octet-stream",size:file.size,url:"/api/files/"+fileId};
}
function applyAgentProductPrice(product,agent) {
  const agentPrice=Number(product?.agent_price);
  if(!agent || !Number.isFinite(agentPrice) || agentPrice<0) return product;
  const publicBase=Number(product.sale_price!==null&&product.sale_price!==undefined?product.sale_price:product.price)||0;
  product.public_price=publicBase;
  product.price=agentPrice;
  product.sale_price=null;
  product.is_agent_price=true;
  return product;
}
async function publicHome(req,env) {
  const products=await all(env,"SELECT p.*,c.name AS category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.status='active' ORDER BY p.featured DESC,p.bestseller DESC,p.created_at DESC LIMIT 12");
  const categories=await all(env,"SELECT * FROM categories WHERE is_active=1 ORDER BY sort_order");
  const announcements=await all(env,"SELECT id,title,slug,excerpt,important,featured_home,priority,published_at,attachments_json FROM announcements WHERE status='published' AND featured_home=1 AND (published_at IS NULL OR datetime(published_at)<=CURRENT_TIMESTAMP) ORDER BY important DESC,priority DESC,published_at DESC LIMIT 8");
  const current=await currentUser(req,env);
  let viewerAgent=null;
  if(current) viewerAgent=await one(env,"SELECT id FROM agents WHERE user_id=? AND status='approved'",current.id);
  if(viewerAgent) products.forEach(p=>applyAgentProductPrice(p,viewerAgent));
  const referral=String(new URL(req.url).searchParams.get("ref")||"").trim().toUpperCase();
  let refCookie="",referralValid=false,referralName="";
  if(referral) {
    const agent=await one(env,"SELECT a.id,a.user_id,u.name FROM agents a JOIN users u ON u.id=a.user_id WHERE a.code=? AND a.status='approved'",referral);
    if(agent&&agent.user_id!==current?.id) {
      referralValid=true;referralName=agent.name||"";
      refCookie=cookie("orm_ref",referral,{secure:new URL(req.url).protocol==="https:",maxAge:30*86400});
    }
  }
  const out=response(req,{products,categories,announcements,store:await one(env,"SELECT value_json FROM settings WHERE key='store'"),storefront:await one(env,"SELECT value_json FROM settings WHERE key='storefront'"),viewer_agent:!!viewerAgent,referral_valid:referralValid,referral_name:referralName});
  if(refCookie) out.headers.append("Set-Cookie",refCookie);
  return out;
}
async function orderDetail(env,orderId,customerView=false) {
  const o=await one(env,"SELECT o.*,u.name AS customer_name,u.email AS customer_email FROM orders o JOIN users u ON u.id=o.user_id WHERE o.id=?",orderId);
  if(!o) return null;
  o.items=await all(env,"SELECT * FROM order_items WHERE order_id=?",orderId);
  if(customerView && o.payment_status==="paid" && ["delivered","completed"].includes(o.status)) {
    for(const item of o.items) {
      const product=item.product_id?await one(env,"SELECT delivery_files_json FROM products WHERE id=?",item.product_id):null;
      item.download_files=jsonParse(product?.delivery_files_json,[]);
    }
  }
  o.payments=await all(env,"SELECT * FROM payments WHERE order_id=? ORDER BY created_at DESC",orderId);
  o.fulfillments=await all(env,"SELECT f.*,u.name AS admin_name FROM fulfillments f LEFT JOIN users u ON u.id=f.admin_id WHERE f.order_id=? ORDER BY f.created_at DESC",orderId);
  if(customerView) {
    delete o.customer_email;
    o.fulfillments=o.fulfillments.map(f=>({id:f.id,kind:f.kind,status:f.status,delivered_text:f.delivered_text,created_at:f.created_at}));
    o.payments=o.payments.map(p=>({id:p.id,amount:p.amount,slip_key:p.slip_key,slip_name:p.slip_name,status:p.status,created_at:p.created_at,rejection_reason:p.rejection_reason}));
  }
  return o;
}
async function createOrder(req,env,user,ctx) {
  const b=await bodyJson(req), items=Array.isArray(b.items)?b.items:[];
  if(!items.length) return fail(req,400);
  // Resolve the buyer's approved agent status before product pricing is calculated.
  const loggedInAgent=await one(env,"SELECT id FROM agents WHERE user_id=? AND status='approved'",user.id);
  let subtotal=0; const resolved=[];
  for(const item of items) {
    const p=await one(env,"SELECT * FROM products WHERE id=? AND status='active'",String(item.productId||""));
    const qty=Math.max(1,Math.min(50,Number(item.qty)||1));
    if(!p) return fail(req,400);
    const isLoggedInAgent=!!loggedInAgent;
    const publicBase=Number(p.sale_price!==null?p.sale_price:p.price)||0;
    const agentBase=Number(p.agent_price);
    const hasAgentPrice=isLoggedInAgent && Number.isFinite(agentBase) && agentBase>=0;
    let unit=hasAgentPrice?agentBase:publicBase, optionName="";
    let selectedOption=null;
    if(item.optionId) {
      selectedOption=await one(env,"SELECT * FROM product_options WHERE id=? AND product_id=?",item.optionId,p.id);
      if(!selectedOption || (selectedOption.stock>0 && selectedOption.stock<qty)) return fail(req,400);
      const legacyPublicPrice=Number(selectedOption.price)||0;
      unit=hasAgentPrice?Math.max(0,Math.round((agentBase+(legacyPublicPrice-publicBase))*100)/100):legacyPublicPrice;
      optionName=selectedOption.label;
    }
    if(p.stock>0 && p.stock<qty) return fail(req,400);

    // Validate configurable option groups against the product settings stored in D1.
    const groups=jsonParse(p.option_groups_json,[]);
    const submitted=item.optionGroups && typeof item.optionGroups==="object" && !Array.isArray(item.optionGroups)?item.optionGroups:{};
    const knownGroups=new Set(); let optionExtra=0; const selectedLabels=[];
    for(const group of groups) {
      if(!group || !group.id) continue;
      const gid=String(group.id); knownGroups.add(gid);
      const choices=Array.isArray(group.options)?group.options:[];
      if(!choices.length) continue;
      const choiceId=String(submitted[gid]||"");
      if(!choiceId) { if(group.required!==false) return fail(req,400); continue; }
      const choice=choices.find(x=>String(x.id)===choiceId);
      if(!choice) return fail(req,400);
      const publicDelta=Number(choice.price_delta??0);
      const agentDelta=Number(choice.agent_price_delta??choice.price_delta??0);
      if(!Number.isFinite(publicDelta) || Math.abs(publicDelta)>10000000 || !Number.isFinite(agentDelta) || Math.abs(agentDelta)>10000000) return fail(req,400);
      optionExtra+=isLoggedInAgent?agentDelta:publicDelta;
      selectedLabels.push(String(group.title||"ตัวเลือกสินค้า")+": "+String(choice.label||""));
    }
    if(Object.keys(submitted).some(gid=>!knownGroups.has(String(gid)))) return fail(req,400);
    unit=Math.round((unit+optionExtra)*100)/100;
    if(!Number.isFinite(unit) || unit<0) return fail(req,400);
    optionName=[optionName,...selectedLabels].filter(Boolean).join(" · ");

    const fields=jsonParse(p.requires_fields_json,[]);
    const entered=item.fields && typeof item.fields==="object" && !Array.isArray(item.fields)?item.fields:{};
    for(const field of fields) {
      if(!field || !field.key) continue;
      const value=String(entered[field.key]??"").trim();
      const conditionalRequired=!!(field.required_if && String(entered[field.required_if.key]??"")===String(field.required_if.value??""));
      if((field.required || conditionalRequired) && !value) return fail(req,400);
      if(value && field.type==="email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return fail(req,400);
      if(value && ["select","radio"].includes(field.type) && Array.isArray(field.options) && field.options.length && !field.options.includes(value)) return fail(req,400);
    }
    const amount=unit*qty; subtotal+=amount;
    const fieldLabels=Object.fromEntries(fields.filter(x=>x&&x.key).map(x=>[x.key,String(x.label||x.key)]));
    resolved.push({p,qty,unit,amount,optionName,entered,fieldLabels,optionId:selectedOption?.id||null});
  }
  let coupon=null, discount=0;
  if(b.coupon) {
    coupon=await one(env,"SELECT * FROM coupons WHERE code=? AND is_active=1",String(b.coupon).toUpperCase());
    const alreadyUsed=coupon?await one(env,"SELECT id FROM coupon_uses WHERE coupon_id=? AND user_id=? LIMIT 1",coupon.id,user.id):null;
    const matchingProduct=resolved.some(x=>!coupon?.product_id || x.p.id===coupon.product_id);
    const matchingCategory=resolved.some(x=>!coupon?.category_id || x.p.category_id===coupon.category_id);
    if(!coupon || alreadyUsed || (coupon.max_uses && coupon.used_count>=coupon.max_uses) || (coupon.starts_at && coupon.starts_at>new Date().toISOString()) || (coupon.ends_at && coupon.ends_at<new Date().toISOString()) || subtotal<coupon.min_total || !matchingProduct || !matchingCategory) return fail(req,400);
    const eligibleSubtotal=resolved.filter(x=>(!coupon.product_id || x.p.id===coupon.product_id) && (!coupon.category_id || x.p.category_id===coupon.category_id)).reduce((sum,x)=>sum+x.amount,0);
    if(eligibleSubtotal<=0) return fail(req,400);
    if(coupon.discount_type==="percent") discount=eligibleSubtotal*Number(coupon.discount_value)/100;
    else discount=Math.min(eligibleSubtotal,Number(coupon.discount_value));
    discount=Math.max(0,Math.min(eligibleSubtotal,discount));
  }
  const tier=await one(env,"SELECT * FROM tiers WHERE min_spend<=? ORDER BY min_spend DESC LIMIT 1",Number(user.lifetime_spend||0));
  const tierDiscount=Number(tier?.discount_percent||0)>0?subtotal*Number(tier.discount_percent)/100:0;
  discount=Math.min(subtotal,discount+tierDiscount);
  const cookieRef=parseCookies(req.headers.get("Cookie")).orm_ref;
  const submittedRef=String(b.referral_code||"").trim().toUpperCase().slice(0,40);
  // The code explicitly carried from the current referral link takes precedence over an older cookie.
  const ref=submittedRef||cookieRef;
  const refAgent=ref?await one(env,"SELECT id,user_id FROM agents WHERE code=? AND status='approved'",ref):null;
  if(submittedRef && !refAgent) return response(req,{error:"รหัสผู้แนะนำไม่ถูกต้อง หรือบัญชีตัวแทนยังไม่ได้รับอนุมัติ",code:"INVALID_REFERRAL_CODE"},400);
  const agent=refAgent&&refAgent.user_id!==user.id?refAgent:null;
  if(coupon?.agent_id && coupon.agent_id!==agent?.id) return fail(req,400);
  const oid=id(), orderNo="OR"+new Date().toISOString().slice(2,10).replace(/-/g,"")+rand(3).toUpperCase();
  const total=Math.max(0,Math.round((subtotal-discount)*100)/100);
  const payment=await one(env,"SELECT value_json FROM settings WHERE key='payment'");
  const pay=jsonParse(payment?.value_json,{});
  if(b.payment_method==="credits") {
    const current=await one(env,"SELECT COALESCE(SUM(amount),0) balance FROM credit_transactions WHERE user_id=?",user.id);
    if(Number(current?.balance||0)<total) return response(req,{error:"เครดิตคงเหลือไม่เพียงพอ กรุณาเติมเครดิตหรือเลือกชำระผ่านพร้อมเพย์",code:"INSUFFICIENT_CREDITS",balance:Number(current?.balance||0),required:total},400);
    const note=String(b.note||"").slice(0,500), statements=[];
    statements.push(env.DB.prepare("INSERT INTO credit_transactions(id,user_id,amount,balance_after,type,reference_type,reference_id,description,created_by) SELECT ?,?,?,COALESCE((SELECT SUM(amount) FROM credit_transactions WHERE user_id=?),0)-?,'purchase','order',?,?,NULL WHERE COALESCE((SELECT SUM(amount) FROM credit_transactions WHERE user_id=?),0)>=? AND NOT EXISTS(SELECT 1 FROM credit_transactions WHERE reference_type='order' AND reference_id=?)").bind(id(),user.id,-total,user.id,total,oid,"ชำระคำสั่งซื้อ "+orderNo,user.id,total,oid));
    statements.push(env.DB.prepare("INSERT INTO orders(id,order_no,user_id,subtotal,discount,total,status,payment_status,payment_method,agent_id,coupon_id,customer_note,expires_at) SELECT ?,?,?,?,?,?,'processing','paid','credits',?,?,?,NULL WHERE EXISTS(SELECT 1 FROM credit_transactions WHERE reference_type='order' AND reference_id=?)").bind(oid,orderNo,user.id,subtotal,discount,total,agent?.id||null,coupon?.id||null,note,oid));
    for(const r of resolved) statements.push(env.DB.prepare("INSERT INTO order_items(id,order_id,product_id,name,option_name,qty,unit_price,amount,fields_json,option_id) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM orders WHERE id=?)").bind(id(),oid,r.p.id,r.p.name,r.optionName,r.qty,r.unit,r.amount,JSON.stringify({...r.entered,__labels:r.fieldLabels}),r.optionId,oid));
    if(coupon) {
      statements.push(env.DB.prepare("UPDATE coupons SET used_count=used_count+1 WHERE id=? AND EXISTS(SELECT 1 FROM orders WHERE id=?)").bind(coupon.id,oid));
      statements.push(env.DB.prepare("INSERT INTO coupon_uses(id,coupon_id,user_id,order_id) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM orders WHERE id=?)").bind(id(),coupon.id,user.id,oid,oid));
    }
    const batch=await env.DB.batch(statements);
    if(!Number(batch?.[0]?.meta?.changes||0)) return response(req,{error:"เครดิตคงเหลือไม่เพียงพอ กรุณาเติมเครดิตแล้วลองอีกครั้ง",code:"INSUFFICIENT_CREDITS"},400);
    const remaining=await one(env,"SELECT COALESCE(SUM(amount),0) balance FROM credit_transactions WHERE user_id=?",user.id);
    await audit(env,user,"create","order",oid,{order_no:orderNo,total,payment_method:"credits"});
    notifyDiscordNewOrder(env,ctx,{id:oid,orderNo,total,user,paymentMethod:"credits",items:resolved});
    notify(env,ctx,user.id,"ชำระคำสั่งซื้อด้วยเครดิตแล้ว","หักเครดิต "+total.toFixed(2)+" บาท สำหรับคำสั่งซื้อ "+orderNo+" · เครดิตคงเหลือ "+Number(remaining?.balance||0).toFixed(2)+" บาท","/credits","ชำระคำสั่งซื้อด้วยเครดิต");
    notify(env,ctx,null,"มีคำสั่งซื้อใหม่","เลขคำสั่งซื้อ "+orderNo+" · สมาชิก "+user.name+" ("+user.email+") · ชำระด้วยเครดิต "+total.toFixed(2)+" บาท","/admin/orders","คำสั่งซื้อใหม่");
    return response(req,{order:{id:oid,order_no:orderNo,total,status:"processing",expires_at:null},payment:{method:"credits"},credit_balance:Number(remaining?.balance||0)});
  }
  const expiryMinutes=Math.max(5,Math.min(1440,Number(pay.expiry_minutes||30)));
  const expiresAt=new Date(Date.now()+expiryMinutes*60000).toISOString();
  await run(env,"INSERT INTO orders(id,order_no,user_id,subtotal,discount,total,status,payment_status,agent_id,coupon_id,customer_note,expires_at) VALUES(?,?,?,?,?, ?,'pending_payment','unpaid',?,?,?,?)",oid,orderNo,user.id,subtotal,discount,total,agent?.id||null,coupon?.id||null,String(b.note||"").slice(0,500),expiresAt);
  for(const r of resolved) await run(env,"INSERT INTO order_items(id,order_id,product_id,name,option_name,qty,unit_price,amount,fields_json,option_id) VALUES(?,?,?,?,?,?,?,?,?,?)",id(),oid,r.p.id,r.p.name,r.optionName,r.qty,r.unit,r.amount,JSON.stringify({...r.entered,__labels:r.fieldLabels}),r.optionId);
  if(coupon) {
    await run(env,"UPDATE coupons SET used_count=used_count+1 WHERE id=?",coupon.id);
    await run(env,"INSERT INTO coupon_uses(id,coupon_id,user_id,order_id) VALUES(?,?,?,?)",id(),coupon.id,user.id,oid);
  }
  const promptpayId=String(env.PROMPTPAY_ID || pay.promptpay_id || "").replace(/\D/g,"");
  const payload=promptpayPayload(promptpayId,total,orderNo);
  await audit(env,user,"create","order",oid,{order_no:orderNo,total});
  notifyDiscordNewOrder(env,ctx,{id:oid,orderNo,total,user,paymentMethod:"promptpay",items:resolved});
  notify(env,ctx,null,"มีคำสั่งซื้อใหม่","เลขคำสั่งซื้อ "+orderNo+" · สมาชิก "+user.name+" ("+user.email+") · ยอดชำระ "+total.toFixed(2)+" บาท รอตรวจสอบการชำระเงิน","/admin/orders","คำสั่งซื้อใหม่");
  notify(env,ctx,user.id,"ยืนยันคำสั่งซื้อ "+orderNo,"ระบบได้รับคำสั่งซื้อของคุณแล้ว กรุณาชำระเงินและส่งหลักฐานในหน้ารายละเอียดคำสั่งซื้อ","/orders/"+oid,"ยืนยันคำสั่งซื้อ "+orderNo);
  return response(req,{order:{id:oid,order_no:orderNo,total,status:"pending_payment",expires_at:expiresAt},payment:{promptpay_payload:payload,account_name:pay.account_name||"",promptpay_id:promptpayId}});
}
async function adminAction(req,env,user,ctx,section,rest) {
  if(!can(user,section,env)) return fail(req,403);
  if(section==="discord" && rest[0]==="test" && req.method==="POST") {
    if(!isOwner(user,env)) return fail(req,403);
    try {
      await sendDiscordWebhook(env,{username:"ORmorstore",content:"✅ ทดสอบการเชื่อมต่อ Discord จาก ORmorstore สำเร็จ",embeds:[{title:"Discord เชื่อมต่อแล้ว",description:"ระบบพร้อมส่งการแจ้งเตือนเมื่อมีคำสั่งซื้อใหม่",color:0x5B879E,timestamp:new Date().toISOString(),footer:{text:"ORmorstore"}}]});
      await audit(env,user,"discord_test","integration","discord",{success:true});
      return response(req,{success:true,message:"ส่งข้อความทดสอบไปยัง Discord แล้ว"});
    } catch(error) {
      await audit(env,user,"discord_test","integration","discord",{success:false,error:String(error?.message||error).slice(0,250)});
      return response(req,{error:String(error?.message||error).slice(0,250)||"ส่งข้อความทดสอบไม่สำเร็จ"},400);
    }
  }
  if(section==="credits" && rest[0]==="grant" && req.method==="POST") {
    const b=await bodyJson(req),email=String(b.email||"").trim().toLowerCase(),amount=Math.round(Number(b.amount||0)*100)/100;
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return response(req,{error:"กรุณากรอกอีเมลสมาชิกให้ถูกต้อง"},400);
    if(!Number.isFinite(amount)||amount<=0||amount>500000) return response(req,{error:"จำนวนเครดิตต้องมากกว่า 0 และไม่เกิน 500,000 บาท"},400);
    const target=await one(env,"SELECT id,name,email FROM users WHERE lower(email)=? AND status='active'",email);
    if(!target) return response(req,{error:"ไม่พบสมาชิกจากอีเมลนี้ หรือบัญชีถูกระงับ"},404);
    const txId=id(),description=String(b.note||"แอดมินเพิ่มเครดิตให้สมาชิก").trim().slice(0,240)||"แอดมินเพิ่มเครดิตให้สมาชิก";
    const inserted=await run(env,"INSERT INTO credit_transactions(id,user_id,amount,balance_after,type,reference_type,reference_id,description,created_by) SELECT ?,?,?,COALESCE((SELECT SUM(amount) FROM credit_transactions WHERE user_id=?),0)+?,'admin_credit','admin_grant',?,?,? WHERE NOT EXISTS(SELECT 1 FROM credit_transactions WHERE reference_type='admin_grant' AND reference_id=?)",txId,target.id,amount,target.id,amount,txId,description,user.id,txId);
    if(!Number(inserted?.meta?.changes||0)) return response(req,{error:"ไม่สามารถเพิ่มเครดิตได้ กรุณาลองใหม่"},409);
    const balance=await one(env,"SELECT COALESCE(SUM(amount),0) balance FROM credit_transactions WHERE user_id=?",target.id);
    await audit(env,user,"credit_grant","user",target.id,{email:target.email,amount,note:description,balance:Number(balance?.balance||0)});
    notify(env,ctx,target.id,"ได้รับเครดิตจาก ORmorstore","แอดมินเพิ่มเครดิตให้คุณ "+amount.toFixed(2)+" บาท · "+description+" · เครดิตคงเหลือ "+Number(balance?.balance||0).toFixed(2)+" บาท","/credits","ORmorstore เพิ่มเครดิตให้คุณแล้ว");
    return response(req,{success:true,user:{id:target.id,name:target.name,email:target.email},amount,balance:Number(balance?.balance||0)});
  }
  if(section==="credits" && rest[0]==="topups" && rest[1] && req.method==="PATCH") {
    const topup=await one(env,"SELECT * FROM credit_topups WHERE id=?",rest[1]);
    if(!topup) return fail(req,404);
    const b=await bodyJson(req),action=String(b.action||"");
    if(action==="approve") {
      if(topup.status==="approved") return response(req,{success:true,already_approved:true});
      if(topup.status!=="pending_review") return response(req,{error:"รายการนี้ยังไม่อยู่ในสถานะรอตรวจสอบ"},400);
      const description="เติมเครดิตผ่านพร้อมเพย์ "+topup.topup_no;
      const results=await env.DB.batch([
        env.DB.prepare("INSERT INTO credit_transactions(id,user_id,amount,balance_after,type,reference_type,reference_id,description,created_by) SELECT ?,t.user_id,t.amount,COALESCE((SELECT SUM(amount) FROM credit_transactions WHERE user_id=t.user_id),0)+t.amount,'topup','credit_topup',t.id,?,? FROM credit_topups t WHERE t.id=? AND t.status='pending_review' AND NOT EXISTS(SELECT 1 FROM credit_transactions WHERE reference_type='credit_topup' AND reference_id=t.id)").bind(id(),description,user.id,topup.id),
        env.DB.prepare("UPDATE credit_topups SET status='approved',reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending_review' AND EXISTS(SELECT 1 FROM credit_transactions WHERE reference_type='credit_topup' AND reference_id=?)").bind(user.id,topup.id,topup.id)
      ]);
      if(!Number(results?.[0]?.meta?.changes||0)) return response(req,{error:"อนุมัติรายการนี้แล้ว หรือสถานะรายการเปลี่ยนไป"},409);
      const balance=await one(env,"SELECT COALESCE(SUM(amount),0) balance FROM credit_transactions WHERE user_id=?",topup.user_id);
      await audit(env,user,"credit_topup_approve","credit_topup",topup.id,{amount:topup.amount,user_id:topup.user_id});
      notify(env,ctx,topup.user_id,"เติมเครดิตสำเร็จ","ระบบเพิ่มเครดิต "+Number(topup.amount).toFixed(2)+" บาทเข้ากระเป๋าของคุณแล้ว · เครดิตคงเหลือ "+Number(balance?.balance||0).toFixed(2)+" บาท","/credits","เติมเครดิตสำเร็จ");
      return response(req,{success:true,balance:Number(balance?.balance||0)});
    }
    if(action==="reject") {
      const reason=String(b.reason||"หลักฐานการชำระเงินไม่ถูกต้อง กรุณาติดต่อร้านค้า").slice(0,300);
      const changed=await run(env,"UPDATE credit_topups SET status='rejected',rejection_reason=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending_review'",reason,user.id,topup.id);
      if(!Number(changed?.meta?.changes||0)) return response(req,{error:"รายการนี้ไม่อยู่ในสถานะรอตรวจสอบ"},409);
      await audit(env,user,"credit_topup_reject","credit_topup",topup.id,{reason});
      notify(env,ctx,topup.user_id,"รายการเติมเครดิตไม่ผ่านการตรวจสอบ",reason+" · รายการ "+topup.topup_no,"/credits","ผลการตรวจสอบการเติมเครดิต");
      return response(req,{success:true});
    }
    return fail(req,400);
  }
  if(section==="options") {
    if(req.method==="DELETE" && rest[0]) { await run(env,"DELETE FROM product_options WHERE id=?",rest[0]); await audit(env,user,"delete","product_option",rest[0],{}); return response(req,{success:true}); }
    const b=await bodyJson(req);
    if(req.method==="POST" || req.method==="PATCH" || req.method==="PUT") {
      const oid=rest[0]||id(), label=String(b.label||"").trim(), productId=String(b.product_id||"");
      const product=await one(env,"SELECT id,name FROM products WHERE id=?",productId);
      if(!label || !product) return fail(req,400);
      const previous=rest[0]?await one(env,"SELECT stock FROM product_options WHERE id=?",oid):null;
      const previousStock=Number(previous?.stock||0),nextStock=Number(b.stock||0);
      if(rest[0]) await run(env,"UPDATE product_options SET product_id=?,label=?,price=?,stock=?,sort_order=? WHERE id=?",productId,label,Number(b.price||0),nextStock,Number(b.sort_order||0),oid);
      else await run(env,"INSERT INTO product_options(id,product_id,label,price,stock,sort_order) VALUES(?,?,?,?,?,?)",oid,productId,label,Number(b.price||0),nextStock,Number(b.sort_order||0));
      await audit(env,user,rest[0]?"update":"create","product_option",oid,{label,productId});
      if(nextStock>previousStock) notify(env,ctx,null,"มีสินค้าเติมเข้าสต๊อก",String(product.name)+" · "+label+" เพิ่มสต๊อกจาก "+previousStock+" เป็น "+nextStock+" ชิ้น","/admin/stock","สินค้าเติมเข้าสต๊อก");
      return response(req,{success:true,id:oid});
    }
  }
  if(section==="orders" && rest.length>=1) {
    const oid=rest[0], b=await bodyJson(req), action=String(b.action||"");
    const o=await one(env,"SELECT * FROM orders WHERE id=?",oid);
    if(!o) return fail(req,404);
    if(action==="approve_payment") {
      await run(env,"UPDATE payments SET status='approved',verified_by=?,verified_at=CURRENT_TIMESTAMP WHERE order_id=? AND status IN ('pending','rejected')",user.id,oid);
      await run(env,"UPDATE orders SET payment_status='paid',status='processing',updated_at=CURRENT_TIMESTAMP WHERE id=?",oid);
      const paymentNote=String(b.note||"").trim().slice(0,500);
      if(paymentNote) await run(env,"INSERT INTO fulfillments(id,order_id,admin_id,kind,status,note,delivered_text) VALUES(?,?,?,?,?,?,?)",id(),oid,user.id,"manual","processing",paymentNote,"");
      await notify(env,ctx,o.user_id,"ตรวจสอบการชำระเงินแล้ว","ร้านตรวจสอบการชำระเงินเรียบร้อย กำลังดำเนินการตามคำสั่งซื้อ"+(paymentNote?"\nหมายเหตุจากร้าน: "+paymentNote:""),"/orders/"+oid,"ชำระเงินเรียบร้อย");
    } else if(action==="reject_payment") {
      const why=String(b.reason||"กรุณาตรวจสอบและส่งสลิปใหม่").slice(0,300);
      await run(env,"UPDATE payments SET status='rejected',verified_by=?,verified_at=CURRENT_TIMESTAMP,rejection_reason=? WHERE order_id=? AND status='pending'",user.id,why,oid);
      await run(env,"UPDATE orders SET payment_status='rejected',status='payment_rejected',updated_at=CURRENT_TIMESTAMP WHERE id=?",oid);
      await notify(env,ctx,o.user_id,"ไม่สามารถยืนยันการชำระเงินได้",why,"/orders/"+oid,"ผลการตรวจสอบการชำระเงิน");
    } else {
      const map={start:["working","กำลังดำเนินการ"],waiting_info:["waiting_info","รอข้อมูลเพิ่มเติม"],game_success:["game_success","เติมเกมสำเร็จ"],email_success:["email_success","ดึงอีเมลเรียบร้อยแล้ว"],delivered:["delivered","ส่งมอบสินค้าแล้ว"],complete:["completed","คำสั่งซื้อสำเร็จ"],cancel:["cancelled","คำสั่งซื้อถูกยกเลิก"],refund:["refunded","คืนเงินแล้ว"]};
      const next=map[action]; if(!next) return fail(req,400);
      if(!["cancel","refund"].includes(action) && o.payment_status!=="paid") return fail(req,400);
      await run(env,"UPDATE orders SET status=?,payment_status=CASE WHEN ?='refunded' THEN 'refunded' ELSE payment_status END,updated_at=CURRENT_TIMESTAMP WHERE id=?",next[0],next[0],oid);
      const kind=action==="game_success"?"game":action==="email_success"?"email":"manual";
      await run(env,"INSERT INTO fulfillments(id,order_id,admin_id,kind,status,note,delivered_text) VALUES(?,?,?,?,?,?,?)",id(),oid,user.id,kind,next[0],String(b.note||"").slice(0,500),String(b.delivered_text||"").slice(0,2000));
      if(action==="complete" && o.status!=="completed") {
        await run(env,"UPDATE users SET lifetime_spend=lifetime_spend+?,points=points+? WHERE id=?",o.total,Math.floor(o.total),o.user_id);
        await run(env,"UPDATE products SET stock=CASE WHEN stock>0 THEN MAX(0,stock-COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id=? AND product_id=products.id AND option_id IS NULL),0)) ELSE stock END WHERE id IN (SELECT product_id FROM order_items WHERE order_id=? AND product_id IS NOT NULL AND option_id IS NULL)",oid,oid);
        await run(env,"UPDATE product_options SET stock=CASE WHEN stock>0 THEN MAX(0,stock-COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id=? AND option_id=product_options.id),0)) ELSE stock END WHERE id IN (SELECT option_id FROM order_items WHERE order_id=? AND option_id IS NOT NULL)",oid,oid);
        if(o.agent_id) {
          const a=await one(env,"SELECT commission_rate,commission_fixed FROM agents WHERE id=?",o.agent_id);
          const lines=await all(env,"SELECT oi.amount,p.commission_rate FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id WHERE oi.order_id=?",oid);
          const configured=lines.some(x=>Number(x.commission_rate||0)>0);
          const base=lines.reduce((sum,x)=>sum+Number(x.amount||0),0);
          const weighted=lines.reduce((sum,x)=>sum+Number(x.amount||0)*(Number(x.commission_rate||0)>0?Number(x.commission_rate):Number(a?.commission_rate||0))/100,0);
          const rate=configured?0:Number(a?.commission_rate||0), fixed=Number(a?.commission_fixed||0);
          const amount=Math.round(((configured?weighted:base*rate/100)+fixed)*100)/100;
          if(amount>0) { const created=await run(env,"INSERT OR IGNORE INTO commissions(id,agent_id,order_id,amount,rate,status) VALUES(?,?,?,?,?,'available')",id(),o.agent_id,oid,amount,rate); if(Number(created?.meta?.changes||0)>0) { const owner=await one(env,"SELECT user_id FROM agents WHERE id=?",o.agent_id); if(owner?.user_id) notify(env,ctx,owner.user_id,"ได้รับค่าคอมมิชชันแล้ว","คำสั่งซื้อ "+o.order_no+" ดำเนินการสำเร็จแล้ว คุณได้รับค่าคอมมิชชัน "+amount.toFixed(2)+" บาท ตรวจสอบประวัติได้ที่ระบบตัวแทน","/agent","ได้รับค่าคอมมิชชันจากคำสั่งซื้อ"); } }
        }
      }
      const msg=action==="game_success"?"ทีมงานเติมเกมให้เรียบร้อยแล้ว":action==="email_success"?"ทีมงานดำเนินการเกี่ยวกับอีเมลเรียบร้อยแล้ว":action==="delivered"?"สินค้าของคุณพร้อมรับแล้ว":next[1];
      const customerNote=String(b.note||"").trim().slice(0,500);
      await notify(env,ctx,o.user_id,next[1],msg+(customerNote?"\nหมายเหตุจากร้าน: "+customerNote:""),"/orders/"+oid,next[1]);
    }
    await audit(env,user,"update","order",oid,{action,note:String(b.note||b.reason||"").slice(0,500)});
    return response(req,{success:true,order:await orderDetail(env,oid)});
  }
  if(section==="announcements") {
    if(req.method==="GET" && rest.length===0) return response(req,await all(env,"SELECT * FROM announcements ORDER BY important DESC,featured_home DESC,priority DESC,updated_at DESC"));
    if(req.method==="POST" || req.method==="PUT") {
      const b=await bodyJson(req), aid=rest[0]||id(), exists=await one(env,"SELECT id,status FROM announcements WHERE id=?",aid);
      const title=String(b.title||"").trim(); if(!title) return fail(req,400);
      const slug=String(b.slug||slugify(title)).slice(0,160);
      const content=sanitizeHtml(b.content_html||"");
      const attachments=JSON.stringify(Array.isArray(b.attachments)?b.attachments:[]);
      const status=b.status==="published"?"published":"draft";
      const fields=[title,slug,String(b.excerpt||"").slice(0,500),content,String(b.content_text||"").slice(0,50000),String(b.editor_json||"").slice(0,100000),attachments,b.featured_home?1:0,b.important?1:0,Math.min(999,Number(b.priority)||0),status,status==="published"?(b.published_at||new Date().toISOString()):null];
      if(exists) await run(env,"UPDATE announcements SET title=?,slug=?,excerpt=?,content_html=?,content_text=?,editor_json=?,attachments_json=?,featured_home=?,important=?,priority=?,status=?,published_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",...fields,aid);
      else await run(env,"INSERT INTO announcements(id,title,slug,excerpt,content_html,content_text,editor_json,attachments_json,featured_home,important,priority,status,published_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",aid,...fields,user.id);
      await audit(env,user,exists?"update":"create","announcement",aid,{title,status});
      if(status==="published" && (!exists || exists.status!=="published")) ctx.waitUntil(broadcastNotification(env,ctx,"ประกาศใหม่จาก ORmorstore",String(b.excerpt||title).slice(0,300),"/updates").catch(()=>{}));
      return response(req,{success:true,id:aid});
    }
    if(req.method==="DELETE" && rest[0]) { await run(env,"DELETE FROM announcements WHERE id=?",rest[0]); await audit(env,user,"delete","announcement",rest[0],{}); return response(req,{success:true}); }
  }
  if(section==="files" && req.method==="POST") {
    const form=await req.formData(), file=form.get("file");
    try { return response(req,{file:await upload(env,file,user)}); } catch { return fail(req,400); }
  }
  if(section==="products" || section==="categories" || section==="coupons" || section==="pages") {
    const table={products:"products",categories:"categories",coupons:"coupons",pages:"store_pages"}[section];
    const restId=rest[0], verb=req.method, b=verb==="DELETE"?{}:await bodyJson(req);
    const columns={
      products:["name","sku","slug","category_id","description","images_json","delivery_files_json","product_type","price","sale_price","agent_price","cost","stock","requires_fields_json","option_groups_json","delivery_method","duration","terms","status","featured","bestseller","commission_rate"],
      categories:["name","slug","description","sort_order","is_active"],
      coupons:["code","discount_type","discount_value","min_total","max_uses","starts_at","ends_at","category_id","product_id","agent_id","is_active"],
      pages:["slug","title","content_html"]
    }[section];
    if(verb==="DELETE" && restId) { await run(env,"DELETE FROM "+table+" WHERE id=?",restId); await audit(env,user,"delete",section,restId,{}); return response(req,{success:true}); }
    if(verb==="POST" || verb==="PUT" || verb==="PATCH") {
      if(section==="products") {
        const productName=String(b.name||"").trim();
        const productType=String(b.product_type||"app");
        const productPrice=Number(b.price??0);
        const categoryId=b.category_id===undefined||b.category_id===""?null:b.category_id;
        if(!productName) return response(req,{error:"กรุณากรอกชื่อสินค้า"},400);
        if(!["app","game","font"].includes(productType)) return response(req,{error:"ประเภทสินค้าไม่ถูกต้อง"},400);
        if(!Number.isFinite(productPrice)||productPrice<0) return response(req,{error:"ราคาหลักไม่ถูกต้อง"},400);
        if(categoryId && !await one(env,"SELECT id FROM categories WHERE id=?",categoryId)) return response(req,{error:"ไม่พบหมวดหมู่สินค้าที่เลือก กรุณาเลือกหมวดหมู่อีกครั้ง"},400);
        if(b.sale_price!==null&&b.sale_price!==undefined&&b.sale_price!==""&&(!Number.isFinite(Number(b.sale_price))||Number(b.sale_price)<0)) return response(req,{error:"ราคาพิเศษไม่ถูกต้อง"},400);
        if(b.agent_price!==null&&b.agent_price!==undefined&&b.agent_price!==""&&(!Number.isFinite(Number(b.agent_price))||Number(b.agent_price)<0)) return response(req,{error:"ราคาตัวแทนไม่ถูกต้อง"},400);
        b.name=productName;
        b.category_id=categoryId;
        b.slug=String(b.slug||slugify(productName)).trim();
      }
      const eid=restId||id(), existing=restId?await one(env,section==="products"?"SELECT id,delivery_method,stock,name FROM products WHERE id=?":"SELECT id FROM "+table+" WHERE id=?",eid):null;
      if(section==="products" && (b.delivery_method===undefined || b.delivery_method===null || b.delivery_method==="")) b.delivery_method=existing?.delivery_method||"manual";
      const values=columns.map(c=>{
        let v=b[c];
        if(c.endsWith("_json") && typeof v!=="string") v=JSON.stringify(v||[]);
        if(c==="content_html") v=sanitizeHtml(v||"");
        if(["featured","bestseller","is_active"].includes(c)) v=v?1:0;
        if(v===undefined) v=(c==="status"?"active":c==="is_active"?1:c==="featured"||c==="bestseller"?0:c==="images_json"||c==="delivery_files_json"||c==="requires_fields_json"||c==="option_groups_json"?"[]":c==="description"||c==="terms"||c==="content_html"?"":null);
        return v;
      });
      try {
        if(existing) await run(env,"UPDATE "+table+" SET "+columns.map(c=>c+"=?").join(",")+(["products","pages"].includes(section)?",updated_at=CURRENT_TIMESTAMP":"")+" WHERE id=?",...values,eid);
        else await run(env,"INSERT INTO "+table+"(id,"+columns.join(",")+") VALUES("+["?"].concat(columns.map(()=>"?")).join(",")+")",eid,...values);
      } catch(error) {
        console.error("admin save failed",section,restId||"new",error?.stack||error?.message||String(error));
        if(section==="products") return response(req,{error:"บันทึกสินค้าไม่สำเร็จ กรุณาตรวจสอบรหัสสินค้า/URL สินค้าว่าซ้ำหรือไม่ และเลือกหมวดหมู่ให้ถูกต้อง",code:"PRODUCT_SAVE_FAILED"},400);
        throw error;
      }
      await audit(env,user,existing?"update":"create",section,eid,{});
      if(section==="products") {
        const previousStock=Number(existing?.stock||0),nextStock=Number(b.stock||0);
        if(nextStock>previousStock) notify(env,ctx,null,"มีสินค้าเติมเข้าสต๊อก","สินค้า "+String(b.name||existing?.name||"สินค้า")+" เพิ่มสต๊อกจาก "+previousStock+" เป็น "+nextStock+" ชิ้น","/admin/stock","สินค้าเติมเข้าสต๊อก");
      }
      return response(req,{success:true,id:eid});
    }
  }
  if(section==="withdrawals" && rest[0]) {
    const b=await bodyJson(req), wid=rest[0], status=b.action==="paid"?"paid":b.action==="reject"?"rejected":b.action==="approve"?"approved":null;
    if(!status) return fail(req,400);
    const w=await one(env,"SELECT * FROM withdrawals WHERE id=?",wid); if(!w) return fail(req,404);
    await run(env,"UPDATE withdrawals SET status=?,note=?,proof_key=COALESCE(?,proof_key),updated_at=CURRENT_TIMESTAMP WHERE id=?",status,String(b.note||"").slice(0,300),b.proof_key||null,wid);
    if(status==="paid") {
      await run(env,"UPDATE commissions SET status='paid',paid_at=CURRENT_TIMESTAMP WHERE agent_id=? AND status='reserved'",w.agent_id);
    } else if(status==="rejected") {
      await run(env,"UPDATE commissions SET status='available' WHERE agent_id=? AND status='reserved'",w.agent_id);
    }
    const a=await one(env,"SELECT user_id FROM agents WHERE id=?",w.agent_id);
    if(a) await notify(env,ctx,a.user_id,"อัปเดตคำขอถอนเงิน","สถานะคำขอถอนเงินของคุณ: "+status,"/agent","อัปเดตการถอนเงิน");
    await audit(env,user,"update","withdrawal",wid,{status});
    return response(req,{success:true});
  }
  if(section==="agents" && rest[0]) {
    const b=await bodyJson(req), status=b.status||"approved";
    await run(env,"UPDATE agents SET status=?,commission_rate=?,commission_fixed=? WHERE id=?",status,Number(b.commission_rate??5),Number(b.commission_fixed??0),rest[0]);
    const a=await one(env,"SELECT user_id FROM agents WHERE id=?",rest[0]);
    if(a) await notify(env,ctx,a.user_id,"อัปเดตสถานะตัวแทน","สถานะตัวแทนของคุณ: "+status,"/agent","อัปเดตสถานะตัวแทน");
    await audit(env,user,"update","agent",rest[0],{status});
    return response(req,{success:true});
  }
  if(section==="members" && rest[0]) {
    const b=await bodyJson(req);
    await run(env,"UPDATE users SET name=?,phone=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",String(b.name||"").slice(0,80),String(b.phone||"").slice(0,40),b.status==="inactive"?"inactive":"active",rest[0]);
    await audit(env,user,"update","member",rest[0],{status:b.status});
    return response(req,{success:true});
  }
  if(section==="tiers") {
    const b=await bodyJson(req), tid=rest[0]||id();
    if(req.method==="DELETE" && rest[0]) { await run(env,"DELETE FROM tiers WHERE id=?",tid); return response(req,{success:true}); }
    if(req.method==="POST" || req.method==="PATCH" || req.method==="PUT") {
      if(rest[0]) await run(env,"UPDATE tiers SET name=?,min_spend=?,discount_percent=?,benefits_json=?,sort_order=? WHERE id=?",String(b.name||"").slice(0,50),Number(b.min_spend||0),Number(b.discount_percent||0),JSON.stringify(b.benefits||[]),Number(b.sort_order||0),tid);
      else await run(env,"INSERT INTO tiers(id,name,min_spend,discount_percent,benefits_json,sort_order) VALUES(?,?,?,?,?,?)",tid,String(b.name||"ระดับสมาชิก"),Number(b.min_spend||0),Number(b.discount_percent||0),JSON.stringify(b.benefits||[]),Number(b.sort_order||0));
      return response(req,{success:true,id:tid});
    }
  }
  if(section==="team" && rest[0]) {
    if(!isOwner(user,env)) return fail(req,403);
    const b=await bodyJson(req);
    await run(env,"UPDATE users SET role=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",String(b.role||"member"),String(b.status||"active"),rest[0]);
    await audit(env,user,"update","team",rest[0],{role:b.role,status:b.status});
    return response(req,{success:true});
  }
  if(section==="reviews" && rest[0]) {
    const b=await bodyJson(req);
    await run(env,"UPDATE reviews SET status=? WHERE id=?",b.status==="approved"?"approved":"rejected",rest[0]);
    return response(req,{success:true});
  }
  if(section==="email-test" && req.method==="POST") {
    if(!isOwner(user,env)) return fail(req,403);
    const b=await bodyJson(req), to=String(b.to||user.email||"").trim(), subject=String(b.subject||"ทดสอบอีเมล ORmorstore").slice(0,180), message=String(b.message||"นี่คือข้อความทดสอบการส่งอีเมลจาก ORmorstore").slice(0,2000);
    if(!to.includes("@")) return fail(req,400);
    const result=await deliverEmail(env,to,subject,mailHtml(subject,message,""));
    await run(env,"INSERT INTO email_logs(id,to_email,subject,status,error) VALUES(?,?,?,?,?)",id(),to,subject,result.status,result.error||"");
    return response(req,{success:result.status==="sent",status:result.status,error:result.error||"",message:result.status==="sent"?"ส่งอีเมลทดสอบแล้ว":(result.error||"ส่งอีเมลไม่สำเร็จ")});
  }
  if(section==="notifications" && req.method==="POST") {
    const b=await bodyJson(req), title=String(b.title||"").trim(), message=String(b.message||"").trim(), target=String(b.target||"all");
    if(!title || !message) return fail(req,400);
    if(b.user_id) {
      await run(env,"INSERT INTO notifications(id,user_id,title,message,link) VALUES(?,?,?,?,?)",id(),b.user_id,title,message,String(b.link||""));
      const targetUser=await one(env,"SELECT email FROM users WHERE id=?",b.user_id);
      if(targetUser?.email) sendMailLater(env,ctx,targetUser.email,title,message,"",b.user_id);
      ctx.waitUntil(pushToUser(env,b.user_id,pushPayload(title,message,b.link)).catch(()=>{}));
    } else {
      await run(env,"INSERT INTO notifications(id,target_role,title,message,link) VALUES(?,?,?,?,?)",id(),target,title,message,String(b.link||""));
      const recipients=target==="all"?await all(env,"SELECT email FROM users WHERE status='active'"):target==="agent"?await all(env,"SELECT u.email FROM users u JOIN agents a ON a.user_id=u.id WHERE a.status='approved'"):await all(env,"SELECT email FROM users WHERE role=? AND status='active'",target);
      for(const recipient of recipients) if(recipient.email) sendMailLater(env,ctx,recipient.email,title,message,"",null);
      const payload=pushPayload(title,message,b.link);
      if(target==="all") ctx.waitUntil(pushToAll(env,payload).catch(()=>{}));
      else if(target==="agent") ctx.waitUntil(pushToAgents(env,payload).catch(()=>{}));
      else if(target==="owner") ctx.waitUntil(pushToOwners(env,payload).catch(()=>{}));
      else ctx.waitUntil(pushToRole(env,target,payload).catch(()=>{}));
    }
    await audit(env,user,"create","notification",null,{title,target,send_email:true,send_push:true});
    return response(req,{success:true});
  }
  if(section==="settings" && req.method==="POST") {
    if(!isOwner(user,env)) return fail(req,403);
    const b=await bodyJson(req);
    for(const [key,value] of Object.entries(b)) await run(env,"INSERT INTO settings(key,value_json,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=CURRENT_TIMESTAMP",key,JSON.stringify(value));
    await audit(env,user,"update","settings","store",Object.keys(b));
    return response(req,{success:true});
  }
  if(section==="support" && rest[0] && req.method==="POST") {
    const b=await bodyJson(req), ticket=await one(env,"SELECT * FROM support_tickets WHERE id=?",rest[0]);
    if(!ticket) return fail(req,404);
    await run(env,"INSERT INTO support_messages(id,ticket_id,user_id,message) VALUES(?,?,?,?)",id(),rest[0],user.id,String(b.message||"").slice(0,4000));
    if(b.status) await run(env,"UPDATE support_tickets SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",b.status,rest[0]);
    await notify(env,ctx,ticket.user_id,"มีการตอบกลับจาก ORmorstore",String(b.message||"ทีมงานตอบกลับคำขอของคุณแล้ว").slice(0,500),"/support","มีการตอบกลับจากร้าน");
    return response(req,{success:true});
  }
  return fail(req,404);
}
async function adminGet(req,env,user,section) {
  if(!can(user,section,env)) return fail(req,403);
  let rows=[];
  switch(section) {
    case "discord": return response(req,{configured:!!discordWebhookUrl(env)});
    case "dashboard": {
      const stats=await one(env,"SELECT (SELECT COUNT(*) FROM orders) orders,(SELECT COUNT(*) FROM orders WHERE status='pending_payment') pending_payment,(SELECT COUNT(*) FROM orders WHERE status IN ('processing','working')) working,(SELECT COUNT(*) FROM orders WHERE status='completed') completed,(SELECT COUNT(*) FROM users) members,(SELECT COUNT(*) FROM users WHERE date(created_at)=date('now')) new_members,(SELECT COALESCE(SUM(total),0) FROM orders WHERE payment_status='paid') revenue,(SELECT COUNT(*) FROM agents) agents");
      const latest=await all(env,"SELECT o.id,o.order_no,o.total,o.status,o.payment_status,o.created_at,u.name customer_name FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 8");
      const payments=await all(env,"SELECT p.*,o.order_no,u.name customer_name FROM payments p JOIN orders o ON o.id=p.order_id JOIN users u ON u.id=o.user_id WHERE p.status='pending' ORDER BY p.created_at DESC LIMIT 6");
      return response(req,{stats,latest,payments});
    }
    case "credits": {
      const topups=await all(env,"SELECT t.*,u.name customer_name,u.email customer_email FROM credit_topups t JOIN users u ON u.id=t.user_id ORDER BY CASE WHEN t.status='pending_review' THEN 0 ELSE 1 END,t.created_at DESC LIMIT 150");
      const recent=await all(env,"SELECT c.*,u.name customer_name,u.email customer_email FROM credit_transactions c JOIN users u ON u.id=c.user_id ORDER BY c.created_at DESC LIMIT 100");
      const stats=await one(env,"SELECT (SELECT COUNT(*) FROM credit_topups WHERE status='pending_review') pending_review,(SELECT COUNT(*) FROM credit_transactions WHERE type='admin_credit') admin_grants,(SELECT COALESCE(SUM(amount),0) FROM credit_transactions) net_credits");
      return response(req,{topups,recent,stats});
    }
    case "orders": rows=await all(env,"SELECT o.*,u.name customer_name,u.email customer_email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 300"); break;
    case "payments": rows=await all(env,"SELECT p.*,o.order_no,o.total,u.name customer_name,u.email FROM payments p JOIN orders o ON o.id=p.order_id JOIN users u ON u.id=o.user_id ORDER BY p.created_at DESC LIMIT 300"); break;
    case "products": rows=await all(env,"SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.created_at DESC"); break;
    case "options": rows=await all(env,"SELECT o.*,p.name product_name FROM product_options o JOIN products p ON p.id=o.product_id ORDER BY p.name,o.sort_order"); break;
    case "categories": rows=await all(env,"SELECT * FROM categories ORDER BY sort_order"); break;
    case "stock": rows=await all(env,"SELECT id,name,sku,product_type,stock,status FROM products ORDER BY stock ASC"); break;
    case "games": rows=await all(env,"SELECT o.id,o.order_no,o.status,o.payment_status,o.created_at,u.name customer_name,oi.name product_name,oi.fields_json,oi.qty FROM orders o JOIN users u ON u.id=o.user_id JOIN order_items oi ON oi.order_id=o.id JOIN products p ON p.id=oi.product_id WHERE p.product_type='game' ORDER BY o.created_at DESC LIMIT 300"); break;
    case "members": rows=await all(env,"SELECT id,email,name,avatar_url,role,status,phone,points,lifetime_spend,tier_id,created_at,last_login_at FROM users ORDER BY created_at DESC LIMIT 500"); break;
    case "tiers": rows=await all(env,"SELECT * FROM tiers ORDER BY sort_order,min_spend"); break;
    case "agents": rows=await all(env,"SELECT a.*,u.name,u.email,u.phone FROM agents a JOIN users u ON u.id=a.user_id ORDER BY a.created_at DESC"); break;
    case "commissions": rows=await all(env,"SELECT c.*,a.code,u.name agent_name,o.order_no FROM commissions c JOIN agents a ON a.id=c.agent_id JOIN users u ON u.id=a.user_id JOIN orders o ON o.id=c.order_id ORDER BY c.created_at DESC LIMIT 500"); break;
    case "withdrawals": rows=await all(env,"SELECT w.*,a.code,u.name agent_name,u.email FROM withdrawals w JOIN agents a ON a.id=w.agent_id JOIN users u ON u.id=a.user_id ORDER BY w.created_at DESC"); break;
    case "coupons": rows=await all(env,"SELECT * FROM coupons ORDER BY created_at DESC"); break;
    case "announcements": rows=await all(env,"SELECT * FROM announcements ORDER BY important DESC,priority DESC,updated_at DESC"); break;
    case "notifications": rows=await all(env,"SELECT * FROM notifications ORDER BY created_at DESC LIMIT 300"); break;
    case "emails": rows=await all(env,"SELECT * FROM email_logs ORDER BY created_at DESC LIMIT 300"); break;
    case "reports": {
      const daily=await all(env,"SELECT date(created_at) day,COUNT(*) orders,SUM(total) sales FROM orders WHERE payment_status='paid' GROUP BY date(created_at) ORDER BY day DESC LIMIT 30");
      const byProduct=await all(env,"SELECT oi.name,SUM(oi.qty) quantity,SUM(oi.amount) sales FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.payment_status='paid' GROUP BY oi.name ORDER BY sales DESC LIMIT 20");
      const byCategory=await all(env,"SELECT c.name,SUM(oi.amount) sales FROM order_items oi JOIN orders o ON o.id=oi.order_id JOIN products p ON p.id=oi.product_id LEFT JOIN categories c ON c.id=p.category_id WHERE o.payment_status='paid' GROUP BY c.name ORDER BY sales DESC");
      return response(req,{daily,byProduct,byCategory});
    }
    case "team": rows=await all(env,"SELECT id,name,email,role,status,created_at,last_login_at FROM users WHERE role!='member' ORDER BY created_at DESC"); break;
    case "settings": {
      const rs=await all(env,"SELECT key,value_json FROM settings");
      return response(req,Object.fromEntries(rs.map(x=>[x.key,jsonParse(x.value_json,{})])));
    }
    case "audit": rows=await all(env,"SELECT a.*,u.name actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 500"); break;
    case "pages": rows=await all(env,"SELECT * FROM store_pages ORDER BY title"); break;
    case "reviews": rows=await all(env,"SELECT r.*,u.name customer_name,p.name product_name FROM reviews r JOIN users u ON u.id=r.user_id JOIN products p ON p.id=r.product_id ORDER BY r.created_at DESC LIMIT 300"); break;
    case "support": rows=await all(env,"SELECT t.*,u.name customer_name,u.email FROM support_tickets t JOIN users u ON u.id=t.user_id ORDER BY t.created_at DESC LIMIT 300"); break;
    default: return fail(req,404);
  }
  return response(req,rows);
}
async function api(req,env,ctx) {
  const url=new URL(req.url), path=url.pathname.replace(/\/+$/,"")||"/";
  const method=req.method;
  if(path==="/api/push/public-key" && method==="GET") return response(req,{publicKey:env.VAPID_PUBLIC_KEY||""});
  if(path==="/api/csrf" && method==="GET") {
    const token=rand(20), r=response(req,{csrf:token});
    r.headers.append("Set-Cookie",cookie("orm_csrf",token,{secure:url.protocol==="https:",maxAge:86400}));
    return r;
  }
  const cookies=parseCookies(req.headers.get("Cookie"));
  if(!["GET","HEAD","OPTIONS"].includes(method)) {
    const origin=req.headers.get("Origin");
    if(origin && origin!==url.origin) return fail(req,403);
    const token=req.headers.get("X-CSRF-Token");
    if(!token || token!==cookies.orm_csrf) return fail(req,403);
  }
  if(path==="/api/home" && method==="GET") return publicHome(req,env);
  if(path==="/api/product-options" && method==="GET") {
    const pid=url.searchParams.get("product_id"); if(!pid) return response(req,[]);
    return response(req,await all(env,"SELECT id,product_id,label,price,stock,sort_order FROM product_options WHERE product_id=? ORDER BY sort_order,label",pid));
  }
  if(path==="/api/products" && method==="GET") {
    const q=String(url.searchParams.get("q")||"").slice(0,80), cat=url.searchParams.get("category");
    const rows=await all(env,"SELECT p.*,c.name category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.status='active' AND (?='' OR p.name LIKE '%'||?||'%' OR p.description LIKE '%'||?||'%') AND (? IS NULL OR p.category_id=? OR c.slug=?) ORDER BY p.featured DESC,p.created_at DESC LIMIT 100",q,q,q,cat,cat,cat);
    let viewerAgent=null;
    const viewer=await currentUser(req,env);
    if(viewer) viewerAgent=await one(env,"SELECT id FROM agents WHERE user_id=? AND status='approved'",viewer.id);
    if(viewerAgent) rows.forEach(p=>applyAgentProductPrice(p,viewerAgent));
    return response(req,rows);
  }
  if(path==="/api/pages" && method==="GET") {
    return response(req,await all(env,"SELECT id,slug,title FROM store_pages ORDER BY title"));
  }
  if(path.startsWith("/api/pages/") && method==="GET") {
    const slug=decodeURIComponent(path.split("/").pop());
    const page=await one(env,"SELECT id,slug,title,content_html,updated_at FROM store_pages WHERE slug=?",slug);
    return page?response(req,page):fail(req,404);
  }
  if(path==="/api/reviews" && method==="GET") {
    const pid=url.searchParams.get("product_id"); if(!pid) return response(req,[]);
    const reviews=await all(env,"SELECT r.id,r.rating,r.content,r.created_at,u.name customer_name FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.product_id=? AND r.status='approved' ORDER BY r.created_at DESC LIMIT 50",pid);
    const summary=await one(env,"SELECT COALESCE(AVG(rating),0) average,COUNT(*) count FROM reviews WHERE product_id=? AND status='approved'",pid);
    return response(req,{reviews,summary});
  }
  if(path==="/api/reviews" && method==="POST") {
    if(!user) return fail(req,401);
    const b=await bodyJson(req), rating=Math.max(1,Math.min(5,Number(b.rating)||0)), productId=String(b.product_id||""), orderId=String(b.order_id||"");
    const order=await one(env,"SELECT id FROM orders WHERE id=? AND user_id=? AND status='completed'",orderId,user.id);
    const item=order?await one(env,"SELECT id FROM order_items WHERE order_id=? AND product_id=?",orderId,productId):null;
    const existing=item?await one(env,"SELECT id FROM reviews WHERE user_id=? AND product_id=? AND order_id=?",user.id,productId,orderId):null;
    if(!item || existing || rating<1) return fail(req,400);
    await run(env,"INSERT INTO reviews(id,user_id,product_id,order_id,rating,content,status) VALUES(?,?,?,?,?,?,'pending')",id(),user.id,productId,orderId,rating,String(b.content||"").slice(0,2000));
    return response(req,{success:true,message:"ส่งรีวิวเพื่อรอตรวจสอบแล้ว"});
  }
  if(path==="/api/announcements" && method==="GET") {
    const rows=await all(env,"SELECT id,title,slug,excerpt,content_html,content_text,attachments_json,important,featured_home,priority,published_at FROM announcements WHERE status='published' AND (published_at IS NULL OR datetime(published_at)<=CURRENT_TIMESTAMP) ORDER BY important DESC,featured_home DESC,priority DESC,published_at DESC LIMIT 100");
    return response(req,rows.map(a=>({...a,attachments:jsonParse(a.attachments_json,[])})));
  }
  if(path.startsWith("/api/announcements/") && method==="GET") {
    const key=decodeURIComponent(path.split("/").pop());
    const a=await one(env,"SELECT * FROM announcements WHERE (id=? OR slug=?) AND status='published'",key,key);
    if(!a) return fail(req,404);
    return response(req,{...a,attachments:jsonParse(a.attachments_json,[])});
  }
  if(path.startsWith("/api/files/") && method==="GET") {
    const f=await getFile(env,path.split("/").pop(),await currentUser(req,env),url.searchParams.get("preview")==="1");
    return f||fail(req,404);
  }
  if(path==="/api/me" && method==="GET") {
    const u=await currentUser(req,env); if(!u) return response(req,{user:null});
    const {google_sub,password_hash,...safe}=u;
    const tier=await one(env,"SELECT * FROM tiers WHERE min_spend<=? ORDER BY min_spend DESC LIMIT 1",Number(u.lifetime_spend||0));
    if(tier && tier.id!==u.tier_id) { await run(env,"UPDATE users SET tier_id=? WHERE id=?",tier.id,u.id); safe.tier_id=tier.id; }
    return response(req,{user:{...safe,tier:tier||null}});
  }
  if(path==="/api/me" && method==="PATCH") {
    const u=await requireUser(req,env); if(!u) return fail(req,401);
    const b=await bodyJson(req), name=String(b.name||"").trim(), phone=String(b.phone||"").trim();
    if(!name || name.length>80) return fail(req,400);
    await run(env,"UPDATE users SET name=?,phone=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",name,phone,u.id);
    return response(req,{success:true});
  }
  if(path==="/api/logout" && method==="POST") {
    const token=cookies.orm_session;
    if(token) await run(env,"DELETE FROM sessions WHERE token_hash=?",await hash(token));
    const r=response(req,{success:true});
    r.headers.append("Set-Cookie",cookie("orm_session","",{httpOnly:true,secure:url.protocol==="https:",maxAge:0}));
    return r;
  }
  const user=await currentUser(req,env);
  if(path==="/api/credits" && method==="GET") {
    if(!user) return fail(req,401);
    const balance=await one(env,"SELECT COALESCE(SUM(amount),0) balance FROM credit_transactions WHERE user_id=?",user.id);
    const transactions=await all(env,"SELECT id,amount,balance_after,type,description,created_at FROM credit_transactions WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 100",user.id);
    const topups=await all(env,"SELECT id,topup_no,amount,status,slip_name,rejection_reason,expires_at,created_at FROM credit_topups WHERE user_id=? ORDER BY created_at DESC LIMIT 30",user.id);
    return response(req,{balance:Number(balance?.balance||0),transactions,topups});
  }
  if(path==="/api/credits/topups" && method==="POST") {
    if(!user) return fail(req,401);
    const b=await bodyJson(req),amount=Math.round(Number(b.amount||0)*100)/100;
    if(!Number.isFinite(amount)||amount<=0||amount>100000) return response(req,{error:"จำนวนเงินต้องมากกว่า 0 และไม่เกิน 100,000 บาท"},400);
    const setting=await one(env,"SELECT value_json FROM settings WHERE key='payment'");
    const pay=jsonParse(setting?.value_json,{});
    const promptpayId=String(env.PROMPTPAY_ID||pay.promptpay_id||"").replace(/\D/g,"");
    const topupId=id(),topupNo="CR"+new Date().toISOString().slice(2,10).replace(/-/g,"")+rand(3).toUpperCase();
    const payload=promptpayPayload(promptpayId,amount,topupNo);
    if(!payload) return response(req,{error:"ร้านค้ายังไม่ได้ตั้งค่าหมายเลขพร้อมเพย์ กรุณาติดต่อร้านค้า"},503);
    const expiryMinutes=Math.max(5,Math.min(1440,Number(pay.expiry_minutes||30)));
    const expiresAt=new Date(Date.now()+expiryMinutes*60000).toISOString();
    await run(env,"INSERT INTO credit_topups(id,topup_no,user_id,amount,status,expires_at) VALUES(?,?,?, ?,'pending_payment',?)",topupId,topupNo,user.id,amount,expiresAt);
    return response(req,{topup:{id:topupId,topup_no:topupNo,amount,status:"pending_payment",expires_at:expiresAt},payment:{promptpay_payload:payload,account_name:pay.account_name||"",promptpay_id:promptpayId}});
  }
  if(path.startsWith("/api/credits/topups/") && path.endsWith("/slip") && method==="POST") {
    if(!user) return fail(req,401);
    const topupId=path.split("/")[4],topup=await one(env,"SELECT * FROM credit_topups WHERE id=? AND user_id=?",topupId,user.id);
    if(!topup||topup.status!=="pending_payment") return response(req,{error:"ไม่พบรายการเติมเครดิตที่รอชำระเงิน หรือรายการนี้ส่งหลักฐานแล้ว"},404);
    if(topup.expires_at&&Date.parse(topup.expires_at)<Date.now()) {
      await run(env,"UPDATE credit_topups SET status='expired',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending_payment'",topupId);
      return response(req,{error:"รายการเติมเครดิตหมดเวลาชำระเงินแล้ว กรุณาสร้างรายการใหม่"},400);
    }
    try {
      const form=await req.formData(),file=form.get("file");if(!file)return fail(req,400);
      const uploaded=await upload(env,file,user);
      const changed=await run(env,"UPDATE credit_topups SET status='pending_review',slip_key=?,slip_name=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND status='pending_payment'",uploaded.id,file.name,topupId,user.id);
      if(!Number(changed?.meta?.changes||0)) return fail(req,409);
      await audit(env,user,"upload_slip","credit_topup",topupId,{file:uploaded.name,amount:topup.amount});
      notify(env,ctx,null,"มีรายการเติมเครดิตรอตรวจสอบ","สมาชิก "+user.name+" ("+user.email+") แจ้งเติมเครดิต "+Number(topup.amount).toFixed(2)+" บาท · "+topup.topup_no,"/admin/credits","รายการเติมเครดิตใหม่");
      return response(req,{success:true});
    } catch { return fail(req,400); }
  }
  if(path==="/api/push/status" && method==="GET") {
    if(!user) return fail(req,401);
    const count=await one(env,"SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id=?",user.id);
    return response(req,{supported:!!env.VAPID_PUBLIC_KEY,count:Number(count?.count||0)});
  }
  if(path==="/api/push/subscribe" && method==="POST") {
    if(!user) return fail(req,401);
    const b=await bodyJson(req), endpoint=String(b.endpoint||""), p256dh=String(b.keys?.p256dh||""), auth=String(b.keys?.auth||"");
    if(!endpoint.startsWith("https://") || endpoint.length>2048 || !p256dh || !auth) return fail(req,400);
    await run(env,"INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth,expiration_time,user_agent) VALUES(?,?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,expiration_time=excluded.expiration_time,user_agent=excluded.user_agent,updated_at=CURRENT_TIMESTAMP",id(),user.id,endpoint,p256dh,auth,b.expirationTime?new Date(b.expirationTime).toISOString():null,String(req.headers.get("User-Agent")||"").slice(0,300));
    return response(req,{success:true});
  }
  if(path==="/api/push/subscribe" && method==="DELETE") {
    if(!user) return fail(req,401);
    const b=await bodyJson(req);
    await run(env,"DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?",user.id,String(b.endpoint||""));
    return response(req,{success:true});
  }
  if(path==="/api/orders" && method==="GET") {
    if(!user) return fail(req,401);
    await run(env,"UPDATE orders SET status='expired',payment_status='expired',updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND expires_at IS NOT NULL AND julianday(expires_at)<julianday('now') AND payment_status IN ('unpaid','reviewing') AND status IN ('pending_payment','pending_review','payment_rejected')",user.id);
    const rows=await all(env,"SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 200",user.id);
    return response(req,rows);
  }
  if(path==="/api/orders" && method==="POST") {
    if(!user) return fail(req,401);
    return createOrder(req,env,user,ctx);
  }
  if(path.startsWith("/api/orders/")) {
    const parts=path.split("/"), oid=parts[3];
    if(parts[4]==="slip" && method==="POST") {
      if(!user) return fail(req,401);
      const order=await one(env,"SELECT * FROM orders WHERE id=? AND user_id=?",oid,user.id);
      if(!order || !["pending_payment","payment_rejected"].includes(order.status)) return fail(req,400);
      if(order.expires_at && Date.parse(order.expires_at)<Date.now()) {
        await run(env,"UPDATE orders SET status='expired',payment_status='expired',updated_at=CURRENT_TIMESTAMP WHERE id=? AND payment_status!='paid'",oid);
        return fail(req,400);
      }
      try {
        const form=await req.formData(), file=form.get("file"); if(!file) return fail(req,400);
        const uploaded=await upload(env,file,user);
        await run(env,"INSERT INTO payments(id,order_id,amount,slip_key,slip_name,status) VALUES(?,?,?,?,?,'pending')",id(),oid,order.total,uploaded.id,file.name);
        await run(env,"UPDATE orders SET status='pending_review',payment_status='reviewing',updated_at=CURRENT_TIMESTAMP WHERE id=?",oid);
        await notify(env,ctx,null,"มีสลิปใหม่รอตรวจสอบ","มีการส่งหลักฐานชำระเงินสำหรับคำสั่งซื้อ "+order.order_no,"/admin/payments","ตรวจสอบสลิป");
        await audit(env,user,"upload_slip","order",oid,{file:uploaded.name});
        return response(req,{success:true});
      } catch { return fail(req,400); }
    }
    if(parts.length===4 && method==="GET") {
      if(!user) return fail(req,401);
      await run(env,"UPDATE orders SET status='expired',payment_status='expired',updated_at=CURRENT_TIMESTAMP WHERE id=? AND expires_at IS NOT NULL AND julianday(expires_at)<julianday('now') AND payment_status IN ('unpaid','reviewing') AND status IN ('pending_payment','pending_review','payment_rejected')",oid);
      const order=await orderDetail(env,oid,user.id=== (await one(env,"SELECT user_id FROM orders WHERE id=?",oid))?.user_id);
      if(!order || (order.user_id!==user.id && !isStaff(user,env))) return fail(req,404);
      if(!order.payments) order.payments=[];
      return response(req,order);
    }
  }
  if(path==="/api/notifications" && method==="GET") {
    if(!user) return fail(req,401);
    const agent=await one(env,"SELECT id FROM agents WHERE user_id=? AND status='approved'",user.id);
    const role=user.role||"member";
    const rows=await all(env,"SELECT * FROM notifications WHERE user_id=? OR target_role='all' OR target_role=? OR (?=1 AND target_role='agent') ORDER BY created_at DESC LIMIT 100",user.id,isOwner(user,env)?"owner":role,agent?1:0);
    return response(req,rows);
  }
  if(path.startsWith("/api/notifications/") && method==="POST") {
    if(!user) return fail(req,401);
    const a=await one(env,"SELECT id FROM agents WHERE user_id=? AND status='approved'",user.id);
    await run(env,"UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE id=? AND (user_id=? OR target_role='all' OR target_role=? OR (?=1 AND target_role='agent'))",path.split("/").pop(),user.id,isOwner(user,env)?"owner":(user.role||"member"),a?1:0);
    return response(req,{success:true});
  }
  if(path==="/api/wishlist" && method==="GET") {
    if(!user) return fail(req,401);
    return response(req,await all(env,"SELECT p.* FROM wishlists w JOIN products p ON p.id=w.product_id WHERE w.user_id=?",user.id));
  }
  if(path==="/api/wishlist" && method==="POST") {
    if(!user) return fail(req,401);
    const b=await bodyJson(req), old=await one(env,"SELECT 1 AS ok FROM wishlists WHERE user_id=? AND product_id=?",user.id,b.product_id);
    if(old) await run(env,"DELETE FROM wishlists WHERE user_id=? AND product_id=?",user.id,b.product_id);
    else await run(env,"INSERT INTO wishlists(user_id,product_id) VALUES(?,?)",user.id,b.product_id);
    return response(req,{saved:!old});
  }
  if(path==="/api/agent/apply" && method==="POST") {
    if(!user) return fail(req,401);
    const old=await one(env,"SELECT id FROM agents WHERE user_id=?",user.id);
    if(old) return response(req,{success:true});
    const storeCfg=await one(env,"SELECT value_json FROM settings WHERE key='storefront'");
    if(jsonParse(storeCfg?.value_json,{allow_agents:true}).allow_agents===false) return fail(req,403);
    const b=await bodyJson(req), code="OR"+rand(4).toUpperCase();
    const aid=id();
    await run(env,"INSERT INTO agents(id,user_id,code,status,payout_details_json) VALUES(?,?,?,'pending',?)",aid,user.id,code,JSON.stringify(b.payout||{}));
    await notify(env,ctx,null,"มีใบสมัครตัวแทนใหม่","มีสมาชิกสมัครเป็นตัวแทนจำหน่าย","/admin/agents","ใบสมัครตัวแทนใหม่");
    return response(req,{success:true});
  }
  if(path==="/api/agent" && method==="GET") {
    if(!user) return fail(req,401);
    const a=await one(env,"SELECT * FROM agents WHERE user_id=?",user.id); if(!a) return response(req,{agent:null});
    const totals=await one(env,"SELECT COALESCE(SUM(amount),0) total,COALESCE(SUM(CASE WHEN status='available' THEN amount ELSE 0 END),0) available,COALESCE(SUM(CASE WHEN status='paid' THEN amount ELSE 0 END),0) paid,COUNT(*) sales FROM commissions WHERE agent_id=?",a.id);
    return response(req,{agent:a,totals,commissions:await all(env,"SELECT c.*,o.order_no FROM commissions c JOIN orders o ON o.id=c.order_id WHERE c.agent_id=? ORDER BY c.created_at DESC LIMIT 100",a.id),withdrawals:await all(env,"SELECT * FROM withdrawals WHERE agent_id=? ORDER BY created_at DESC",a.id)});
  }
  if(path==="/api/agent/withdraw" && method==="POST") {
    if(!user) return fail(req,401);
    const a=await one(env,"SELECT * FROM agents WHERE user_id=? AND status='approved'",user.id); if(!a) return fail(req,403);
    const activeWithdrawal=await one(env,"SELECT id FROM withdrawals WHERE agent_id=? AND status IN ('pending','approved') LIMIT 1",a.id);
    if(activeWithdrawal) return fail(req,400);
    const b=await bodyJson(req), amount=Number(b.amount||0), bal=await one(env,"SELECT COALESCE(SUM(amount),0) total FROM commissions WHERE agent_id=? AND status='available'",a.id);
    const cfg=await one(env,"SELECT value_json FROM settings WHERE key='commission'"), min=Number(jsonParse(cfg?.value_json,{}).min_withdrawal||100);
    if(amount<min || amount!==Number(Number(bal.total).toFixed(2))) return fail(req,400);
    await run(env,"INSERT INTO withdrawals(id,agent_id,amount,payout_details_json) VALUES(?,?,?,?)",id(),a.id,amount,JSON.stringify(b.payout||jsonParse(a.payout_details_json,{})));
    await run(env,"UPDATE commissions SET status='reserved' WHERE agent_id=? AND status='available'",a.id);
    await notify(env,ctx,null,"มีคำขอถอนค่าคอมมิชชัน","ตัวแทน "+a.code+" ส่งคำขอถอนเงิน","/admin/withdrawals","คำขอถอนเงินใหม่");
    return response(req,{success:true});
  }
  if(path==="/api/support" && method==="GET") {
    if(!user) return fail(req,401);
    return response(req,await all(env,"SELECT * FROM support_tickets WHERE user_id=? ORDER BY created_at DESC",user.id));
  }
  if(path.startsWith("/api/support/") && method==="GET") {
    if(!user) return fail(req,401);
    const tid=path.split("/").pop(), ticket=await one(env,"SELECT * FROM support_tickets WHERE id=? AND user_id=?",tid,user.id);
    if(!ticket) return fail(req,404);
    const messages=await all(env,"SELECT m.*,u.name sender_name,u.role sender_role FROM support_messages m JOIN users u ON u.id=m.user_id WHERE m.ticket_id=? ORDER BY m.created_at",tid);
    return response(req,{ticket,messages});
  }
  if(path.startsWith("/api/support/") && method==="POST") {
    if(!user) return fail(req,401);
    const tid=path.split("/").pop(), ticket=await one(env,"SELECT * FROM support_tickets WHERE id=? AND user_id=?",tid,user.id);
    if(!ticket || ticket.status==="closed") return fail(req,400);
    const b=await bodyJson(req); if(!String(b.message||"").trim()) return fail(req,400);
    await run(env,"INSERT INTO support_messages(id,ticket_id,user_id,message) VALUES(?,?,?,?)",id(),tid,user.id,String(b.message).slice(0,4000));
    await run(env,"UPDATE support_tickets SET status='open',updated_at=CURRENT_TIMESTAMP WHERE id=?",tid);
    await notify(env,ctx,null,"มีข้อความตอบกลับจากลูกค้า","มีข้อความใหม่ในคำขอ "+ticket.subject,"/admin/support","ข้อความใหม่จากลูกค้า");
    return response(req,{success:true});
  }
  if(path==="/api/support" && method==="POST") {
    if(!user) return fail(req,401);
    const b=await bodyJson(req), tid=id();
    await run(env,"INSERT INTO support_tickets(id,user_id,subject,message) VALUES(?,?,?,?)",tid,user.id,String(b.subject||"").slice(0,140),String(b.message||"").slice(0,4000));
    await run(env,"INSERT INTO support_messages(id,ticket_id,user_id,message) VALUES(?,?,?,?)",id(),tid,user.id,String(b.message||"").slice(0,4000));
    await notify(env,ctx,null,"มีข้อความติดต่อร้านใหม่","มีลูกค้าส่งคำถามเข้ามา","/admin/support","มีข้อความจากลูกค้า");
    return response(req,{success:true,id:tid});
  }
  if(path.startsWith("/api/admin/")) {
    if(!isStaff(user,env)) return fail(req,403);
    const parts=path.slice("/api/admin/".length).split("/");
    const section=parts.shift();
    if(section==="credits" && parts[0]==="search" && method==="GET") {
      if(!can(user,"credits",env)) return fail(req,403);
      const q=String(url.searchParams.get("q")||"").trim().slice(0,100);
      if(q.length<2) return response(req,[]);
      const matches=await all(env,"SELECT id,name,email,role FROM users WHERE status='active' AND (lower(email) LIKE '%'||lower(?)||'%' OR lower(name) LIKE '%'||lower(?)||'%') ORDER BY CASE WHEN lower(email)=lower(?) THEN 0 ELSE 1 END,name LIMIT 10",q,q,q);
      return response(req,matches);
    }
    if(section==="discord" && method==="GET") { if(!isOwner(user,env)) return fail(req,403); return response(req,{configured:!!discordWebhookUrl(env)}); }
    if(section==="support" && parts[0] && method==="GET") {
      if(!can(user,"support",env)) return fail(req,403);
      const ticket=await one(env,"SELECT t.*,u.name customer_name,u.email FROM support_tickets t JOIN users u ON u.id=t.user_id WHERE t.id=?",parts[0]);
      if(!ticket) return fail(req,404);
      const messages=await all(env,"SELECT m.*,u.name sender_name,u.role sender_role FROM support_messages m JOIN users u ON u.id=m.user_id WHERE m.ticket_id=? ORDER BY m.created_at",parts[0]);
      return response(req,{ticket,messages});
    }
    if(method==="GET") return adminGet(req,env,user,section);
    return adminAction(req,env,user,ctx,section,parts);
  }
  return fail(req,404);
}
export default {
  async fetch(req,env,ctx) {
    try {
      const url=new URL(req.url);
      if(url.pathname==="/sw.js") return new Response(SERVICE_WORKER_SOURCE,{headers:{"Content-Type":"application/javascript; charset=utf-8","Cache-Control":"no-cache","Service-Worker-Allowed":"/","X-Content-Type-Options":"nosniff"}});
      if(url.pathname==="/manifest.webmanifest") return new Response(JSON.stringify({id:"/?pwa=20261202-icon2",name:"ORmorstore",short_name:"ORmorstore",description:"ORmorstore Digital Goods Store",start_url:"/?source=pwa&v=20261202-icon2",scope:"/",display:"standalone",orientation:"portrait-primary",background_color:"#fffaf0",theme_color:"#edf6fa",categories:["shopping"],icons:[{src:"/assets/icons/icon-192.png?v=20261202",sizes:"192x192",type:"image/png",purpose:"any maskable"}]}),{headers:{"Content-Type":"application/manifest+json; charset=utf-8","Cache-Control":"no-store"}});
      if(url.pathname==="/icon.svg" || url.pathname==="/favicon.ico") return Response.redirect(new URL("/assets/icons/icon-192.png?v=20261202",url),302);
      if(url.pathname==="/app-icon.webp") { const obj=await env.FILES.get("public/ormorstore-app-icon.webp"); if(!obj) return new Response("Not found",{status:404}); return new Response(obj.body,{headers:{"Content-Type":"image/webp","Cache-Control":"public, max-age=86400","X-Content-Type-Options":"nosniff"}}); }
      if(url.pathname==="/assets/icons/icon-192.png" || url.pathname==="/icon-192.png") { const obj=await env.FILES.get("public/icon-192.png"); if(!obj) return new Response("Not found",{status:404}); return new Response(obj.body,{headers:{"Content-Type":"image/png","Cache-Control":"public, max-age=31536000, immutable","X-Content-Type-Options":"nosniff"}}); }
      if(url.pathname==="/auth/google") return authStart(req,env);
      if(url.pathname==="/auth/callback") return authCallback(req,env,ctx);
      if(url.pathname.startsWith("/api/")) {
        if(req.method==="OPTIONS") return new Response(null,{status:204,headers:{"Access-Control-Allow-Methods":"GET,POST,PATCH,PUT,DELETE,OPTIONS","Access-Control-Allow-Headers":"Content-Type,X-CSRF-Token","Access-Control-Allow-Origin":url.origin}});
        return await api(req,env,ctx);
      }
      if(url.pathname==="/health") return new Response("ok",{headers:{"Content-Type":"text/plain"}});
      return new Response(html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff","Referrer-Policy":"strict-origin-when-cross-origin","X-Frame-Options":"SAMEORIGIN","Permissions-Policy":"camera=(), microphone=(), geolocation=()"}});
    } catch(error) {
      console.error("Unhandled Worker request",req.method,new URL(req.url).pathname,error?.stack||error?.message||String(error));
      if(new URL(req.url).pathname.startsWith("/api/")) return fail(req,500);
      return new Response("เกิดข้อผิดพลาด ไม่สามารถทำรายการได้",{status:500});
    }
  }
};