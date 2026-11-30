// 影片三步驟直傳 Google 雲端硬碟：/video/init -> 直接 XHR PUT 至 Google -> /video/complete

export async function postVideo(sess, it, { api, setItem }) {
  if (!it.videoUploaded) {
    setItem(it, { text: '建立影片上傳', tone: 'active', pct: 2 });
    let initRes;
    try {
      const r = await fetch(`${api}/video/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(it.meta),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok) return { ok: false, status: r.status, body };
      if (body && body.duplicate) return { ok: true, status: 200, body };
      initRes = body;
    } catch (_) {
      return { ok: false, status: 0, body: null };
    }
    const putRes = await new Promise((resolve) => {
      const x = new XMLHttpRequest();
      sess.xhrs.add(x);
      x.open('PUT', initRes.upload_url);
      x.timeout = 0; // 大影片不設短逾時，避免慢速網路中斷
      if (it.mime) x.setRequestHeader('Content-Type', it.mime);
      x.upload.onprogress = (e) => {
        if (e.lengthComputable) setItem(it, { text: '上傳影片至雲端硬碟', pct: Math.max(5, Math.min(95, Math.round((e.loaded / e.total) * 95))) });
      };
      const end = (status, text) => {
        sess.xhrs.delete(x);
        let body = null;
        try { body = JSON.parse(text); } catch (_) { /* 非 JSON */ }
        resolve({ ok: status >= 200 && status < 300, status, body });
      };
      x.onload = () => end(x.status, x.responseText);
      x.onerror = () => end(0, '');
      x.onabort = () => end(0, '');
      x.send(it.file);
    });
    if (sess.cancelled) return { ok: false, status: 0, body: null };
    if (!putRes.ok) {
      // 404/410 代表 resumable session 過期，交由重試機制重新 init
      const st = putRes.status === 404 || putRes.status === 410 ? 500 : putRes.status;
      return { ok: false, status: st, body: null };
    }
    it.videoUploaded = {
      upload_token: initRes.upload_token,
      drive_id: (putRes.body && putRes.body.id) || '',
    };
  }
  setItem(it, { text: '寫入索引與縮圖', tone: 'active', pct: 98 });
  try {
    const fd = new FormData();
    fd.append('upload_token', it.videoUploaded.upload_token);
    if (it.videoUploaded.drive_id) fd.append('drive_id', it.videoUploaded.drive_id);
    if (it.thumb) fd.append('thumb', it.thumb, 'thumb.jpg');
    const cr = await fetch(`${api}/video/complete`, { method: 'POST', body: fd });
    const cbody = await cr.json().catch(() => null);
    if (cr.status === 400) it.videoUploaded = null;
    return { ok: cr.ok, status: cr.status, body: cbody };
  } catch (_) {
    return { ok: false, status: 0, body: null };
  }
}
