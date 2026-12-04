/* LS POS SaaS : connexion Supabase, contrôle de licence, synchronisation des données */
(function () {
  const C = window.SAAS_CONFIG || {};
  const KEYS = ['ls_pos_catalog','ls_pos_sales','ls_pos_seq','ls_pos_cfg','ls_pos_sup','ls_pos_ord','ls_pos_exp','ls_pos_gen','ls_pos_closings','ls_pos_journal','ls_pos_inv'];
  const GRACE_MS = 72 * 3600 * 1000;           // tolérance hors ligne
  const origSet = Storage.prototype.setItem;
  const sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
  let uid = null, unlocked = false, pulling = false, timer = null;
  const dirty = new Set();

  // ---------- Écran de verrouillage (affiché AVANT que l'app soit visible) ----------
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0d1117;color:#fff;display:flex;align-items:center;justify-content:center;font-family:Segoe UI,Roboto,Arial,sans-serif;padding:16px';
  ov.innerHTML = '<div style="width:100%;max-width:340px;background:#1f2630;border:1px solid #2e3846;border-radius:12px;padding:20px">' +
    '<h2 style="margin-bottom:4px;color:#58a6ff">LS POS</h2><div id="sMsg" style="color:#9aa5b4;font-size:13px;margin-bottom:12px">Chargement…</div>' +
    '<div id="sForm" style="display:none"><input id="sShop" placeholder="Nom du magasin (inscription)" style="display:none;width:100%;margin-bottom:8px;padding:10px;border-radius:8px;border:1px solid #2e3846;background:#161b22;color:#fff">' +
    '<input id="sMail" type="email" placeholder="E-mail" autocomplete="username" style="width:100%;margin-bottom:8px;padding:10px;border-radius:8px;border:1px solid #2e3846;background:#161b22;color:#fff">' +
    '<input id="sPw" type="password" placeholder="Mot de passe (10+ caractères)" autocomplete="current-password" style="width:100%;margin-bottom:12px;padding:10px;border-radius:8px;border:1px solid #2e3846;background:#161b22;color:#fff">' +
    '<button id="sGo" style="width:100%;padding:11px;border:0;border-radius:8px;background:#0066cc;color:#fff;font-weight:700">Se connecter</button>' +
    '<button id="sTog" style="width:100%;margin-top:8px;padding:8px;border:0;background:none;color:#58a6ff">Créer un compte</button></div>' +
    '<button id="sOut" style="display:none;width:100%;margin-top:8px;padding:10px;border:0;border-radius:8px;background:#37474f;color:#fff">Se déconnecter</button></div>';
  document.documentElement.appendChild(ov);
  const $ = id => ov.querySelector('#' + id);
  const say = (t, err) => { $('sMsg').textContent = t; $('sMsg').style.color = err ? '#ff7b72' : '#9aa5b4'; };
  let signup = false;
  $('sTog').onclick = () => { signup = !signup; $('sShop').style.display = signup ? 'block' : 'none'; $('sGo').textContent = signup ? 'Créer le compte' : 'Se connecter'; $('sTog').textContent = signup ? 'J\'ai déjà un compte' : 'Créer un compte'; };
  $('sGo').onclick = async () => {
    const email = $('sMail').value.trim(), password = $('sPw').value;
    if (!email || password.length < 10) return say('E-mail et mot de passe (10 caractères min.) requis', true);
    say('Veuillez patienter…');
    const r = signup
      ? await sb.auth.signUp({ email, password, options: { data: { shop_name: $('sShop').value.trim() } } })
      : await sb.auth.signInWithPassword({ email, password });
    if (r.error) return say(r.error.message, true);
    if (signup && !r.data.session) return say('Compte créé. Confirmez votre e-mail, puis connectez-vous. Votre accès sera activé par l\'administrateur.');
    start();
  };
  $('sOut').onclick = logout;

  // ---------- Synchronisation ----------
  Storage.prototype.setItem = function (k, v) {
    origSet.call(this, k, v);
    if (unlocked && !pulling && this === localStorage && KEYS.includes(k)) { dirty.add(k); clearTimeout(timer); timer = setTimeout(flush, 1500); }
  };
  async function flush() {
    if (!unlocked || !dirty.size || !navigator.onLine) return;
    for (const k of [...dirty]) {
      let val; try { val = JSON.parse(localStorage.getItem(k)); } catch (e) { dirty.delete(k); continue; }
      const { error } = await sb.from('store_data').upsert({ user_id: uid, key: k, value: val, updated_at: new Date().toISOString() });
      if (!error) dirty.delete(k); else if (error.code === '42501' || error.code === 'PGRST301') return relock('Licence invalide ou expirée.');
    }
  }
  async function pull() {
    const { data, error } = await sb.from('store_data').select('key,value');
    if (error) throw error;
    const have = new Set(); let changed = false; pulling = true;
    (data || []).forEach(r => { have.add(r.key); const s = JSON.stringify(r.value); if (localStorage.getItem(r.key) !== s) { origSet.call(localStorage, r.key, s); changed = true; } });
    pulling = false;
    KEYS.forEach(k => { if (!have.has(k) && localStorage.getItem(k) != null) dirty.add(k); }); // 1re migration : on envoie l'existant
    return changed;
  }

  // ---------- Cycle de vie ----------
  async function start() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) { say('Connectez-vous'); $('sForm').style.display = 'block'; return; }
    uid = session.user.id; $('sForm').style.display = 'none'; say('Vérification de la licence…');
    let st;
    try { const r = await sb.rpc('my_status'); if (r.error) throw r.error; st = r.data; }
    catch (e) { // hors ligne : on tolère 72 h si ce même compte s'est déjà connecté sur cet appareil
      const ok = Number(localStorage.getItem('saas_ok') || 0);
      if (localStorage.getItem('saas_uid') === uid && Date.now() - ok < GRACE_MS) return unlock();
      $('sOut').style.display = 'block'; return say('Connexion impossible. Réessayez en ligne.', true);
    }
    if (!st || !st.is_active) { $('sOut').style.display = 'block'; return say('Compte en attente d\'activation par l\'administrateur.'); }
    if (!st.licensed) { $('sOut').style.display = 'block'; return say('Licence absente, expirée ou révoquée. Contactez votre fournisseur.', true); }
    // autre utilisateur sur cet appareil : on efface ses données locales
    const prev = localStorage.getItem('saas_uid');
    if (prev && prev !== uid) KEYS.concat('ls_pos_cart', 'ls_pos_shift', 'ls_pos_invdraft').forEach(k => localStorage.removeItem(k));
    origSet.call(localStorage, 'saas_uid', uid);
    let changed = false; try { changed = await pull(); } catch (e) { say('Synchronisation impossible : ' + e.message, true); return $('sOut').style.display = 'block'; }
    if ((changed || prev !== uid) && !sessionStorage.getItem('saas_reload')) { sessionStorage.setItem('saas_reload', '1'); return location.reload(); }
    sessionStorage.removeItem('saas_reload');
    unlock(); flush();
  }
  function unlock() {
    unlocked = true; origSet.call(localStorage, 'saas_ok', String(Date.now())); ov.style.display = 'none';
    if (!window.__saasLoop) window.__saasLoop = setInterval(recheck, 5 * 60 * 1000);
    addBtn();
  }
  async function recheck() {
    if (!navigator.onLine) return flush();
    const r = await sb.rpc('my_status');
    if (r.error) return;
    if (!r.data || !r.data.is_active || !r.data.licensed) return relock('Votre licence a été désactivée ou a expiré.');
    origSet.call(localStorage, 'saas_ok', String(Date.now())); flush();
  }
  function relock(msg) { unlocked = false; ov.style.display = 'flex'; $('sForm').style.display = 'none'; $('sOut').style.display = 'block'; say(msg, true); }
  async function logout() {
    try { await flush(); } catch (e) {}
    await sb.auth.signOut();
    KEYS.concat('ls_pos_cart', 'ls_pos_shift', 'ls_pos_invdraft', 'saas_uid', 'saas_ok').forEach(k => localStorage.removeItem(k));
    location.reload();
  }
  function addBtn() {
    if (document.getElementById('saasOut')) return;
    const b = document.createElement('button'); b.id = 'saasOut'; b.textContent = '⎋'; b.title = 'Déconnexion du compte';
    b.style.cssText = 'position:fixed;right:6px;bottom:6px;z-index:9999;width:30px;height:30px;border-radius:50%;border:1px solid #2e3846;background:#0d1117;color:#9aa5b4;opacity:.6';
    b.onclick = () => confirm('Se déconnecter de ce compte ?') && logout();
    document.body.appendChild(b);
  }
  window.addEventListener('online', flush);
  sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT' && unlocked) location.reload(); });
  start();
})();
