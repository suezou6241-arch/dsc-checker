// Google Drive へのCSVアップロード（Google Identity Services + Drive API v3）
// スコープは最小権限 drive.file（本アプリが作成したファイルのみ）。
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER_NAME = 'Curling_DSC_Logs';

let gisPromise = null;
let token = null;
let tokenExp = 0;
let tokenClientId = null;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisPromise) return gisPromise;
  gisPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisPromise = null;
      reject(new Error('Google認証ライブラリを読み込めませんでした（オフラインの可能性）'));
    };
    document.head.append(s);
  });
  return gisPromise;
}

function requestToken(clientId) {
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        token = r.access_token;
        tokenExp = Date.now() + (Number(r.expires_in) - 60) * 1000;
        tokenClientId = clientId;
        resolve(token);
      },
      error_callback: (e) => reject(new Error(
        e.type === 'popup_closed' ? 'Googleログインがキャンセルされました' : (e.message || e.type || '認証エラー'))),
    });
    client.requestAccessToken();
  });
}

async function getToken(clientId) {
  await loadGis();
  if (token && tokenClientId === clientId && Date.now() < tokenExp) return token;
  return requestToken(clientId);
}

async function api(url, options, clientId, retry = true) {
  const t = await getToken(clientId);
  const res = await fetch(url, { ...options, headers: { ...(options?.headers || {}), Authorization: `Bearer ${t}` } });
  if (res.status === 401 && retry) {
    token = null;
    return api(url, options, clientId, false);
  }
  if (!res.ok) {
    let msg = `Drive API エラー (${res.status})`;
    try {
      const j = await res.json();
      if (j?.error?.message) msg += `: ${j.error.message}`;
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json();
}

async function ensureFolder(clientId) {
  const q = encodeURIComponent(
    `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const found = await api(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&spaces=drive`, {}, clientId);
  if (found.files?.length) return found.files[0].id;
  const created = await api('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  }, clientId);
  return created.id;
}

/** CSV（BOMなし本文）を Curling_DSC_Logs フォルダへ保存し { id, webViewLink } を返す。 */
export async function uploadToDrive({ clientId, fileName, csv }) {
  const folderId = await ensureFolder(clientId);
  const boundary = `dsc${Math.random().toString(36).slice(2)}`;
  const metadata = { name: fileName, parents: [folderId], mimeType: 'text/csv' };
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    'Content-Type: text/csv; charset=UTF-8',
    '',
    `\uFEFF${csv}`, // UTF-8 BOM 付き
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  }, clientId);
}
