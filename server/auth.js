const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');
const db = require('./db');
const { GOOGLE_CLIENT_ID, SESSION_SECRET, SESSION_DAYS, IS_PROD } = require('./config');

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);
const COOKIE = 'pinky_sid';

// ---- cookie phiên: base64url(payload).hmac -----------------------------
function sign(payloadB64) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
}

function createToken(uid) {
  const payload = Buffer.from(
    JSON.stringify({ uid, exp: Date.now() + SESSION_DAYS * 86400 * 1000 })
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.uid || data.exp < Date.now()) return null;
    return data.uid;
  } catch {
    return null;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch { /* bỏ qua cookie hỏng */ }
  }
  return out;
}

function uidFromRequest(req) {
  return verifyToken(parseCookies(req.headers.cookie)[COOKIE]);
}

function setSessionCookie(res, uid) {
  const flags = [
    `${COOKIE}=${encodeURIComponent(createToken(uid))}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_DAYS * 86400}`,
  ];
  if (IS_PROD) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function requireAuth(req, res, next) {
  const uid = uidFromRequest(req);
  if (!uid) return res.status(401).json({ code: 'UNAUTHENTICATED', message: 'Bạn chưa đăng nhập.' });
  req.uid = uid;
  next();
}

// ---- đăng nhập Google: server tự xác minh ID token -----------------------
async function loginWithGoogle(credential) {
  const ticket = await googleClient.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
  const p = ticket.getPayload();
  if (!p || !p.sub || !p.email) throw new Error('Token Google không hợp lệ');
  if (p.email_verified === false) throw new Error('Email Google chưa được xác minh');

  const row = {
    google_sub: p.sub,
    email: p.email.toLowerCase(),
    name: (p.name || p.email.split('@')[0]).slice(0, 80),
    avatar_url: p.picture || null,
  };
  // Lần đầu: tạo tài khoản với tên Google. Các lần sau: chỉ cập nhật email/ảnh, KHÔNG ghi đè tên người dùng đã tự đổi.
  const { data: found, error: findErr } = await db.from('users').select('id').eq('google_sub', p.sub).maybeSingle();
  if (findErr) throw findErr;
  let data, error;
  if (found) {
    ({ data, error } = await db.from('users').update({ email: row.email, avatar_url: row.avatar_url })
      .eq('id', found.id).select('id,email,name,avatar_url').single());
  } else {
    ({ data, error } = await db.from('users').insert(row).select('id,email,name,avatar_url').single());
  }
  if (error) throw error;
  return data;
}

async function getUser(uid) {
  const { data } = await db.from('users').select('id,email,name,avatar_url').eq('id', uid).maybeSingle();
  return data;
}

module.exports = {
  COOKIE, parseCookies, uidFromRequest, setSessionCookie, clearSessionCookie,
  requireAuth, loginWithGoogle, getUser,
};
