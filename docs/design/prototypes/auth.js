/* ============================================================
 * auth.js — 模拟鉴权（仅 UI 演示）
 * 账号数据保存在浏览器 localStorage，无真实安全保证；
 * 真实项目中应替换为服务端会话/JWT。
 * ============================================================ */
(function () {
  'use strict';
  var USERS_KEY = 'suhua.users';
  var SESSION_KEY = 'suhua.session';

  /* 首次访问自动播种一个演示管理员账号 */
  function seed() {
    try {
      if (!localStorage.getItem(USERS_KEY)) {
        localStorage.setItem(USERS_KEY, JSON.stringify([
          { name: 'suhua', email: 'suhua@admin.dev', pass: 'admin123', role: 'admin', createdAt: '2026-08-30' }
        ]));
      }
    } catch (e) { /* ignore */ }
  }

  function getUsers() { try { return JSON.parse(localStorage.getItem(USERS_KEY) || '[]'); } catch (e) { return []; } }
  function getSession() { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; } }
  function setSession(u) { try { localStorage.setItem(SESSION_KEY, JSON.stringify(u)); } catch (e) {} }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); } catch (e) {} }
  function isLoggedIn() { return !!getSession(); }
  function logout() { clearSession(); location.href = './index.html'; }

  window.auth = {
    seed: seed,
    getUsers: getUsers,
    getSession: getSession,
    setSession: setSession,
    clearSession: clearSession,
    isLoggedIn: isLoggedIn,
    logout: logout,

    /* 注册：返回 { ok, msg?, user? } */
    register: function (name, email, pass) {
      name = (name || '').trim();
      email = (email || '').trim().toLowerCase();
      if (!name || !email || !pass) return { ok: false, msg: '请填写完整信息' };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, msg: '邮箱格式不正确' };
      if (pass.length < 6) return { ok: false, msg: '密码至少 6 位' };
      var users = getUsers();
      if (users.some(function (u) { return u.email === email; })) return { ok: false, msg: '该邮箱已被注册' };
      if (users.some(function (u) { return u.name === name; })) return { ok: false, msg: '该用户名已被占用' };
      var user = { name: name, email: email, pass: pass, role: 'user', createdAt: new Date().toISOString().slice(0, 10) };
      users.push(user);
      localStorage.setItem(USERS_KEY, JSON.stringify(users));
      return { ok: true, user: user };
    },

    /* 登录：返回 { ok, msg?, user? } */
    login: function (email, pass) {
      email = (email || '').trim().toLowerCase();
      var users = getUsers();
      var u = null;
      for (var i = 0; i < users.length; i++) {
        if (users[i].email === email && users[i].pass === pass) { u = users[i]; break; }
      }
      if (!u) return { ok: false, msg: '邮箱或密码错误' };
      return { ok: true, user: u };
    },

    /* 访问守卫：未登录则跳转登录页（带 next 回跳），返回是否放行 */
    guard: function (next) {
      if (!isLoggedIn()) {
        location.replace('./login.html?next=' + encodeURIComponent(next || './index.html'));
        return false;
      }
      return true;
    }
  };

  /* 顶栏导航状态：工作台仅登录可见；登录/退出互斥显示 */
  function wireNav() {
    var nav = document.querySelector('nav');
    if (!nav) return;
    var ws = nav.querySelector('.js-ws');
    var lg = nav.querySelector('.js-lg');
    var uo = nav.querySelector('.js-uo');
    var un = nav.querySelector('.js-un');
    var s = getSession();
    if (s) {
      if (ws) ws.style.display = '';
      if (lg) lg.style.display = 'none';
      if (uo) uo.style.display = '';
      if (un) un.textContent = s.name;
    } else {
      if (ws) ws.style.display = 'none';
      if (lg) lg.style.display = '';
      if (uo) uo.style.display = 'none';
    }
    if (uo) {
      uo.addEventListener('click', function (e) { e.preventDefault(); logout(); });
    }
  }

  seed();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireNav);
  } else {
    wireNav();
  }
})();
