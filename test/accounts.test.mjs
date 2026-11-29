// Accounts (RULES.md §2): sign-up with the beta password, login codes, sessions,
// email change, admin rename/ban, preferences and ntfy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeD1 } from "./support/fakes.mjs";

const { handleAuth } = await build("auth.js");

test("accounts, login codes, admin and preferences", async (t) => {
  const { DB, sql } = fakeD1();
  const sent = [], refuse = new Set();
  const EMAIL = { send: async (msg) => { if (refuse.has(msg.to)) { const e = new Error("nope"); e.code = "E_RECIPIENT_PLAN_RESTRICTED"; throw e; } sent.push(msg); } };
  const env = { DB, EMAIL, BETA_PASSWORD: "test-beta-pass" };
  let cookie = "";
  async function call(method, path, body, extra = {}) {
    const h = { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "cf-connecting-ip": "1.2.3.4", ...extra };
    const res = await handleAuth(new Request("https://revolutiongame.com" + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), env);
    const sc = res.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    return [res.status, await res.json()];
  }
  const lastCode = () => sent.at(-1).subject.match(/(\d{6})/)[1];
  const ok = (c, msg) => assert.ok(c, msg);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  let r;
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Player 3',email:'a@x.com'}); ok(r[0]===400,'reserved name rejected: '+r[1].error);
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:' Kaye',email:'a@x.com'}); ok(r[0]===400,'leading space rejected');
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Ka',email:'a@x.com'}); ok(r[0]===400,'too short rejected');
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Kaye!',email:'a@x.com'}); ok(r[0]===400,'bad chars rejected');
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Kaye',email:'Kaye@X.com'}); ok(r[0]===200 && sent.length===1,'signup sends code');
  ok(sql.prepare('SELECT COUNT(*) n FROM players').get().n===0,'no account before code entered');
  const c1=lastCode();
  r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:c1==='000000'?'111111':'000000'}); ok(r[0]===400 && /4 tries/.test(r[1].error),'wrong code: '+r[1].error);
  r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:c1}); ok(r[0]===200 && r[1].player.name==='Kaye' && cookie.startsWith('rg_session='),'right code creates account + session');
  r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:c1}); ok(r[0]===400,'code single use');
  r=await call('GET','/api/me'); ok(r[0]===200 && r[1].player.email==='kaye@x.com','me works');
  const myCookie=cookie;
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'KAYE',email:'other@x.com'}); ok(r[0]===409,'name unique ignoring case');
  cookie='';
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Whatever',email:'kaye@x.com'}); ok(r[0]===200 && /already have/.test(sent.at(-1).text),'signup with existing email sends login code instead');
  r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:lastCode()}); ok(r[0]===200 && r[1].player.name==='Kaye','that code logs into existing account');
  cookie='';
  const before=sent.length; r=await call('POST','/api/auth/login',{email:'nobody@x.com'}); ok(r[0]===200 && sent.length===before,'unknown email: same answer, no email');
  // 5 wrong tries cancels
  r=await call('POST','/api/auth/login',{email:'kaye@x.com'}); const good=lastCode(); const bad=good==='000000'?'111111':'000000';
  for(let i=0;i<5;i++) r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:bad});
  r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:good}); ok(r[0]===400,'code cancelled after 5 wrong tries');
  // rate limit per email (5/hour)
  r=await call('POST','/api/auth/login',{email:'kaye@x.com'}); r=await call('POST','/api/auth/login',{email:'kaye@x.com'}); r=await call('POST','/api/auth/login',{email:'kaye@x.com'}); ok(r[0]===429,'rate limited: '+r[1].error);
  // new code cancels old
  sql.exec("DELETE FROM login_codes");
  await call('POST','/api/auth/login',{email:'kaye@x.com'}); const old=lastCode(); await call('POST','/api/auth/login',{email:'kaye@x.com'}); const nw=lastCode();
  if(old!==nw){ r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:old}); ok(r[0]===400,'older code cancelled by newer'); }
  // expiry
  sql.exec("DELETE FROM login_codes"); await call('POST','/api/auth/login',{email:'kaye@x.com'}); sql.exec("UPDATE login_codes SET expires_at='2000-01-01T00:00:00.000Z'");
  r=await call('POST','/api/auth/verify',{email:'kaye@x.com',code:lastCode()}); ok(r[0]===400,'expired code rejected');
  // refused recipient
  refuse.add('tester@x.com'); r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Tester',email:'tester@x.com'}); ok(r[0]===422,'unverified address: '+r[1].error);
  // CSRF
  cookie=myCookie; r=await call('POST','/api/auth/logout',{}, {origin:'https://evil.com'}); ok(r[0]===403,'cross-site post blocked');
  // change email
  r=await call('POST','/api/me/email',{email:'new@x.com'}); ok(r[0]===200 && sent.at(-1).to==='new@x.com','change email: code to new address');
  r=await call('POST','/api/me/email/verify',{code:lastCode()}); ok(r[0]===200 && r[1].player.email==='new@x.com','email changed');
  // second user for admin tests
  cookie=''; sql.exec("DELETE FROM login_codes"); await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Mark',email:'m@x.com'}); await call('POST','/api/auth/verify',{email:'m@x.com',code:lastCode()}); const markCookie=cookie;
  r=await call('POST','/api/me/email',{email:'new@x.com'}); ok(r[0]===409,'cannot take another account email');
  r=await call('POST','/api/admin/players/1/ban',{reason:'x'}); ok(r[0]===403,'non-admin blocked from admin');
  sql.exec("UPDATE players SET is_admin=1 WHERE name='Kaye'"); cookie=myCookie;
  r=await call('GET','/api/admin/players?q=ma'); ok(r[0]===200 && r[1].players.length===1,'admin search');
  r=await call('POST','/api/admin/players/2/rename',{name:'kaye'}); ok(r[0]===409,'rename to taken name blocked');
  r=await call('POST','/api/admin/players/2/rename',{name:'Mark B'}); ok(r[0]===200,'admin rename');
  r=await call('POST','/api/admin/players/1/ban',{reason:'x'}); ok(r[0]===400,'cannot ban self');
  r=await call('POST','/api/admin/players/2/ban',{reason:'Offensive name'}); ok(r[0]===200,'admin ban');
  cookie=markCookie; r=await call('GET','/api/me'); ok(r[0]===401,'banned player logged out');
  cookie=''; sql.exec("DELETE FROM login_codes"); await call('POST','/api/auth/login',{email:'m@x.com'}); r=await call('POST','/api/auth/verify',{email:'m@x.com',code:lastCode()}); ok(r[0]===403 && /Offensive/.test(r[1].error),'banned cannot log in: '+r[1].error);
  cookie=myCookie; r=await call('POST','/api/admin/players/2/unban',{}); ok(r[0]===200,'unban');
  r=await call('POST','/api/auth/logout',{}); ok(r[0]===200,'logout'); r=await call('GET','/api/me'); ok(r[0]===401,'logged out');
  const st=sql.prepare('SELECT login_count FROM players WHERE id=1').get(); ok(st.login_count===2,'login count tracked');

  // ---- beta gate
  cookie='';
  r=await call('POST','/api/auth/signup',{name:'Newbie',email:'nb@x.com'}); ok(r[0]===403 && /beta password/.test(r[1].error),'no beta password: '+r[1].error);
  r=await call('POST','/api/auth/signup',{betaPassword:'Test-Beta-Pass',name:'Newbie',email:'nb@x.com'}); ok(r[0]===403,'wrong beta password rejected');
  r=await call('POST','/api/auth/signup',{betaPassword:' test-beta-pass ',name:'Newbie',email:'nb@x.com'}); ok(r[0]===200,'right beta password accepted (spaces trimmed)');
  delete env.BETA_PASSWORD;
  r=await call('POST','/api/auth/signup',{betaPassword:'test-beta-pass',name:'Other',email:'o@x.com'}); ok(r[0]===403 && /closed/.test(r[1].error),'secret unset: sign-up closed');
  env.BETA_PASSWORD='test-beta-pass';
  // ---- preferences
  cookie=''; sql.exec('DELETE FROM login_codes'); await call('POST','/api/auth/login',{email:'new@x.com'}); await call('POST','/api/auth/verify',{email:'new@x.com',code:lastCode()});
  r=await call('GET','/api/me'); ok(r[1].player.emailAlerts.turn===true && r[1].player.ntfyTopic===null,'defaults: alerts on, no ntfy');
  r=await call('POST','/api/me/preferences',{emailAlerts:{turn:false}}); ok(r[0]===200 && r[1].player.emailAlerts.turn===false && r[1].player.emailAlerts.gameEnd===true,'toggle one alert');
  r=await call('GET','/api/me'); ok(r[1].player.emailAlerts.turn===false,'alert setting persisted');
  r=await call('POST','/api/me/preferences',{ntfyTopic:'bad topic!'}); ok(r[0]===400,'bad ntfy topic rejected');
  r=await call('POST','/api/me/ntfy/test',{}); ok(r[0]===400,'test needs topic first');
  r=await call('POST','/api/me/preferences',{ntfyTopic:'revolution-abc123'}); ok(r[0]===200 && r[1].player.ntfyTopic==='revolution-abc123' && r[1].player.emailAlerts.turn===false,'ntfy topic saved, alerts untouched');
  const fetched=[]; globalThis.fetch=async (u,o)=>{ fetched.push([u,o]); return new Response('{}',{status:200}) };
  r=await call('POST','/api/me/ntfy/test',{}); ok(r[0]===200 && fetched[0][0]==='https://ntfy.sh/revolution-abc123' && /Test alert for Kaye/.test(fetched[0][1].body),'ntfy test sent to ntfy.sh');
  r=await call('POST','/api/me/ntfy/test',{}); ok(r[0]===429,'ntfy test rate limited');
  r=await call('POST','/api/me/preferences',{ntfyTopic:''}); ok(r[0]===200 && r[1].player.ntfyTopic===null,'empty topic turns ntfy off');
  cookie=''; r=await call('POST','/api/me/preferences',{ntfyTopic:'x'}); ok(r[0]===401,'preferences need login');

});
