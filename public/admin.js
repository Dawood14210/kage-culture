// KAGE Culture admin bundle (PERF-1: extracted from admin.html).

    // ================================================================
    // CONSTANTS
    // ================================================================
    // Single source of truth for product categories (matches config.js on server).
    const CATEGORY_OPTIONS = [
      { value: 'graphic-tees', label: 'Graphic Tees' },
      { value: 'anime', label: 'Anime Shirts' },
      { value: 'pants', label: 'Pants' }
    ];
    function populateCategorySelects() {
      const targets = ['prodCategory', 'quickCategory', 'productCategoryFilter'];
      targets.forEach(function(id) {
        const sel = document.getElementById(id);
        if (!sel) return;
        const placeholder = sel.querySelector('option[value=""]');
        Array.from(sel.options).forEach(function(o){ if(o.value) sel.removeChild(o); });
        CATEGORY_OPTIONS.forEach(function(c){
          const opt = document.createElement('option');
          opt.value = c.value; opt.textContent = c.label;
          sel.appendChild(opt);
        });
        if (placeholder) sel.insertBefore(placeholder, sel.firstChild);
      });
    }

    // ================================================================
    // LOADING FEEDBACK (spinners + skeletons)
    // ================================================================
    // Every admin request ticks a top-of-page progress bar (see the fetch
    // wrapper below), so an action always looks alive even when the control
    // that triggered it is a row menu with nowhere to put a spinner. Shown
    // only after a short delay so instant cache hits do not flash.
    let busyRequests = 0;
    let busyBarTimer = null;
    function busyBar() {
      let bar = document.getElementById('adminBusyBar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'adminBusyBar';
        bar.className = 'busy-bar';
        bar.setAttribute('aria-hidden', 'true');
        bar.innerHTML = '<span></span>';
        document.body.appendChild(bar);
      }
      return bar;
    }
    function beginBusy() {
      busyRequests++;
      if (busyRequests !== 1) return;
      busyBarTimer = setTimeout(function() {
        busyBarTimer = null;
        if (busyRequests > 0) busyBar().classList.add('on');
      }, 140);
    }
    function endBusy() {
      busyRequests = Math.max(0, busyRequests - 1);
      if (busyRequests > 0) return;
      if (busyBarTimer) { clearTimeout(busyBarTimer); busyBarTimer = null; }
      busyBar().classList.remove('on');
    }
    // btnLoading() swaps a button's label for a spinner while a request runs
    // and restores the exact original markup afterwards, so no action ever
    // looks unresponsive. skeletonRows() gives lists their shape while the
    // first page of data is in flight (rows are aria-hidden, the list gets
    // aria-busy).
    const SPINNER_HTML = '<span class="spinner" aria-hidden="true"></span>';
    function btnLoading(btn, loading, label) {
      if (!btn) return;
      if (loading) {
        if (btn.dataset._loading === '1') return;
        btn.dataset._loading = '1';
        btn.dataset._origHtml = btn.innerHTML;
        btn.dataset._origDisabled = btn.disabled ? '1' : '0';
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.classList.add('is-loading');
        const text = label != null ? label : (btn.textContent || '').trim();
        btn.innerHTML = SPINNER_HTML + (text ? '<span class="btn-loading-label">' + esc(text) + '</span>' : '');
      } else {
        if (btn.dataset._loading !== '1') return;
        delete btn.dataset._loading;
        if (btn.dataset._origHtml != null) btn.innerHTML = btn.dataset._origHtml;
        delete btn.dataset._origHtml;
        btn.disabled = btn.dataset._origDisabled === '1';
        delete btn.dataset._origDisabled;
        btn.removeAttribute('aria-busy');
        btn.classList.remove('is-loading');
      }
    }
    // Overlay spinner for icon/label buttons inside table rows: the label is
    // hidden by CSS and a ring spins in its place, so the row shows *which*
    // action is running.
    function busyButton(btn, on) {
      if (!btn || btn.tagName !== 'BUTTON') return;
      if (on) {
        btn.classList.add('btn-busy');
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
      } else {
        btn.classList.remove('btn-busy');
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
      }
    }
    function skeletonRows(n, opts) {
      const withThumb = !opts || opts.thumb !== false;
      let html = '';
      for (let i = 0; i < (n || 4); i++) {
        html += '<div class="skel-row" aria-hidden="true">'
          + (withThumb ? '<div class="skeleton skel-thumb"></div>' : '')
          + '<div class="skel-row-body">'
          + '<div class="skeleton skel-line skel-line-wide"></div>'
          + '<div class="skeleton skel-line skel-line-sm"></div>'
          + '</div>'
          + '<div class="skeleton skel-line skel-line-end"></div>'
          + '</div>';
      }
      return html;
    }
    function setListLoading(el, html) {
      if (!el) return;
      el.innerHTML = html;
      el.setAttribute('aria-busy', 'true');
    }
    function clearListBusy(el) {
      if (el) el.removeAttribute('aria-busy');
    }
    // Shimmer over a set of value elements while their request is running.
    // The previous text is stashed and restored on failure, replaced on success
    // (call order matters: clear first, then write the real numbers).
    function setValuesLoading(ids, on) {
      (ids || []).forEach(function(id) {
        const el = document.getElementById(id);
        if (!el) return;
        if (on) {
          if (el.dataset._stat === undefined) el.dataset._stat = el.textContent;
          el.innerHTML = '<span class="skeleton skel-stat" aria-hidden="true"></span>';
        } else if (el.dataset._stat !== undefined) {
          el.textContent = el.dataset._stat;
          delete el.dataset._stat;
        }
      });
    }
    const DASHBOARD_STAT_IDS = ['statProducts', 'statOrders', 'statRevenue', 'statPending', 'statLowStock'];
    function setStatsLoading(on) { setValuesLoading(DASHBOARD_STAT_IDS, on); }

    // ================================================================
    // STATE
    // ================================================================
    let isLoggedIn = false;
    let products = [];
    let selectedProductIds = new Set();
    let visibleProductIds = [];
    let currentImageFiles = { front: null, back: null };
    // Extra gallery photos (up to 4 on top of front/back). Each item is either
    // an existing remote photo ({ url, blob: null }) or a fresh upload
    // ({ url: objectURL, blob }). originalExtraUrls remembers what the product
    // had when editing started, so removed photos can be deleted server-side.
    let extraImageItems = [];
    let originalExtraUrls = [];

    // CSRF token helpers — the token lives in the kage.csrf cookie.
    const _origFetch = window.fetch;
    function getCsrfToken() {
      const cookies = document.cookie.split(';').map(c => c.trim());
      const csrfCookie = cookies.find(c => c.startsWith('kage.csrf='));
      return csrfCookie ? csrfCookie.split('=')[1] : '';
    }
    function hasHeader(headers, name) {
      if (!headers) return false;
      if (typeof headers.has === 'function') return headers.has(name);
      return Object.keys(headers).some(k => k.toLowerCase() === name.toLowerCase());
    }
    function setHeader(headers, name, value) {
      if (!headers) return { [name]: value };
      if (typeof headers.set === 'function') { headers.set(name, value); return headers; }
      headers[name] = value;
      return headers;
    }

    // /admin is an HTML response, so a normal page load already carries the
    // cookie; this covers a cleared/blocked/expired cookie by asking the small
    // no-store endpoint for a fresh token before the first state-changing
    // request. One in-flight request per page load.
    let csrfTokenRequest = null;
    function ensureCsrfToken() {
      const existing = getCsrfToken();
      if (existing) return Promise.resolve(existing);
      if (!csrfTokenRequest) {
        csrfTokenRequest = _origFetch.call(window, '/api/csrf', { cache: 'no-store' })
          .then(res => (res && res.ok ? res.json() : null))
          .then(data => getCsrfToken() || (data && data.token) || '')
          .catch(() => getCsrfToken())
          .then(token => { if (!token) csrfTokenRequest = null; return token; });
      }
      return csrfTokenRequest;
    }

    // Monkey-patch fetch to add the CSRF token to state-changing requests
    // (obtaining one first when the cookie is missing) and to bounce back to the
    // login screen when the session expires mid-use (any 401 from the API while
    // we believed we were logged in).
    window.fetch = async function(url, opts) {
      if (opts && opts.method && ['POST','PUT','PATCH','DELETE'].includes(opts.method.toUpperCase())) {
        if (!hasHeader(opts.headers, 'X-CSRF-Token')) {
          const token = await ensureCsrfToken();
          if (token) opts.headers = setHeader(opts.headers, 'X-CSRF-Token', token);
        }
      }
      let apiPath = '';
      try { const u = typeof url === 'string' ? url : (url && url.url) || ''; apiPath = u.startsWith('/api/') ? u : ''; } catch (e) {}
      // Progress bar for every API call, including ones whose button lives in
      // a dropdown that closed on click.
      if (apiPath) beginBusy();
      let res;
      try {
        res = await _origFetch.call(this, url, opts);
      } finally {
        if (apiPath) endBusy();
      }
      if (apiPath && res.status === 401 && isLoggedIn && typeof showLogin === 'function') showLogin();
      return res;
    };

    // Escape user-provided text before injecting into innerHTML (prevents stored XSS)
    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    // Inline SVG icon helper (references the sprite at the top of <body>)
    function icon(name) {
      return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
    }

    // Rating stars as SVG (filled up to `rating`, outline beyond; min 1 like before)
    function starRating(rating) {
      const n = Math.max(1, Math.min(5, Number(rating) || 0));
      let out = '';
      for (let i = 1; i <= 5; i++) out += '<svg class="icon' + (i <= n ? ' icon-fill' : '') + '" aria-hidden="true"><use href="#i-star"/></svg>';
      return out;
    }

    // ================================================================
    // DASHBOARD STATS
    // ================================================================
    async function loadDashboardStats() {
      setStatsLoading(true);
      const recentListEl = document.getElementById('recentOrdersList');
      if (recentListEl && !recentListEl.querySelector('.recent-order-row')) {
        setListLoading(recentListEl, skeletonRows(4, { thumb: false }));
      }
      try {
        const res = await fetch('/api/admin/stats/dashboard');
        if (!res.ok) { setStatsLoading(false); clearListBusy(recentListEl); return; }
        const s = await res.json();
        setStatsLoading(false);
        document.getElementById('statProducts').textContent = s.products;
        document.getElementById('statOrders').textContent = s.orders;
        document.getElementById('statRevenue').textContent = fmtRs(s.revenue);
        document.getElementById('statPending').textContent = s.pendingOrders;
        const sidebarPending = document.getElementById('sidebarPendingCount');
        if (sidebarPending) {
          sidebarPending.textContent = String(s.pendingOrders || 0);
          sidebarPending.classList.toggle('zero', !s.pendingOrders);
        }
        if (s.ordersByStatus) { orderStatusCounts = s.ordersByStatus; updateOrderTabs(); }
        // Low-stock card label follows the configured threshold (was hard-coded "<5")
        const lowLabel = document.querySelector('.low-stock-card .stat-label');
        if (lowLabel && s.lowStockThreshold != null) lowLabel.textContent = 'Low Stock (<' + s.lowStockThreshold + ')';
        // Recent orders
        const recentList = document.getElementById('recentOrdersList');
        if (recentList && s.recentOrders) {
          if (!s.recentOrders.length) {
            recentList.innerHTML = '<div class="empty-state">No orders yet.</div>';
          } else {
            let rhtml = '<div class="product-row header-row"><span>Order</span><span>Customer</span><span>Total</span><span>Status</span><span>Date</span></div>';
            s.recentOrders.forEach(o => {
              const st = (o.status || 'pending').toLowerCase();
              const statusLabel = {pending:'Pending',awaiting_verification:'Awaiting Payment',confirmed:'Confirmed',shipped:'Shipped',delivered:'Delivered',cancelled:'Cancelled'}[st] || st;
              const date = (o.created_at || '').replace('T', ' ').slice(0, 16);
              // data-label feeds the phone layout: the column legend is hidden
              // once rows wrap into cards, so each cell names itself.
              rhtml += '<div class="product-row recent-order-row clickable-row">'
                + '<div data-label="Order"><div class="p-name">' + esc(o.order_number) + '</div></div>'
                + '<div class="p-category" data-label="Customer">' + esc(o.customer_name) + '</div>'
                + '<div class="p-price" data-label="Total">' + fmtRs(o.total) + '</div>'
                + '<div class="status-cell" data-label="Status">'
                + '<span class="status-badge status-' + esc(st) + '">' + statusLabel + '</span></div>'
                + '<div class="p-category" data-label="Date">' + esc(date) + '</div>'
                + '</div>';
            });
            recentList.innerHTML = rhtml;
            recentList.querySelectorAll('.recent-order-row').forEach(r => r.addEventListener('click', function() { switchSection('orders'); }));
          }
        }
        // Low stock
        const lowEl = document.getElementById('statLowStock');
        if (lowEl) lowEl.textContent = s.lowStockCount || 0;
      } catch (err) {
        setStatsLoading(false);
      } finally {
        clearListBusy(document.getElementById('recentOrdersList'));
      }
    }
    // Refresh dashboard stats after product/order changes
    function refreshStatsIfNeeded() { loadDashboardStats(); }

    // ================================================================
    // AUTH
    // ================================================================
    async function checkAuth() {
      try {
        const res = await fetch('/api/admin/me');
        if (res.ok) {
          const data = await res.json();
          isLoggedIn = true;
          document.getElementById('loginPage').style.display = 'none';
          document.getElementById('dashboard').style.display = 'flex';
          document.getElementById('adminEmail').textContent = data.admin.email;
          const topEmail = document.getElementById('adminEmailTop');
          if (topEmail) topEmail.textContent = data.admin.email;
          switchSection('dashboard');
          populateCategorySelects();
    loadProducts();
          loadOrders();
          loadDashboardStats();
          refreshCancelledCount();
        } else {
          showLogin();
        }
      } catch {
        showLogin();
      }
    }

    function showLogin() {
      document.getElementById('loginPage').style.display = 'flex';
      document.getElementById('dashboard').style.display = 'none';
      // Always come back to the sign-in view, never a stale reset view.
      const loginView = document.getElementById('loginView');
      const resetView = document.getElementById('loginResetView');
      if (loginView) loginView.classList.remove('admin-hide');
      if (resetView) resetView.classList.add('admin-hide');
      isLoggedIn = false;
    }

    // Forgot password — the login card has its own form now, so the old
    // The browser dialog is gone. Both views live in the same card.
    function showResetView() {
      const loginView = document.getElementById('loginView');
      const resetView = document.getElementById('loginResetView');
      if (!loginView || !resetView) return;
      loginView.classList.add('admin-hide');
      resetView.classList.remove('admin-hide');
      const err = document.getElementById('loginResetError');
      const msg = document.getElementById('loginResetMsg');
      if (err) { err.textContent = ''; err.style.display = 'none'; }
      if (msg) { msg.hidden = true; msg.textContent = ''; }
      // Carry the email that was already typed into the sign-in form.
      const loginEmail = document.getElementById('loginEmail');
      const resetEmail = document.getElementById('loginResetEmail');
      if (resetEmail && loginEmail && loginEmail.value.trim()) resetEmail.value = loginEmail.value.trim();
      setTimeout(() => resetEmail && resetEmail.focus(), 60);
      // Escape backs out of the reset view instead of leaving a dead end.
      if (!showResetView._escBound) {
        showResetView._escBound = true;
        document.addEventListener('keydown', (e) => {
          const resetView = document.getElementById('loginResetView');
          if (e.key === 'Escape' && resetView && !resetView.classList.contains('admin-hide')) {
            e.preventDefault();
            showLoginView();
          }
        });
      }
    }

    function showLoginView() {
      const loginView = document.getElementById('loginView');
      const resetView = document.getElementById('loginResetView');
      if (!loginView || !resetView) return;
      resetView.classList.add('admin-hide');
      loginView.classList.remove('admin-hide');
      const err = document.getElementById('loginResetError');
      if (err) err.style.display = 'none';
      setTimeout(() => document.getElementById('loginEmail').focus(), 60);
    }

    async function submitPasswordResetRequest(e) {
      if (e && e.preventDefault) e.preventDefault();
      const input = document.getElementById('loginResetEmail');
      const errEl = document.getElementById('loginResetError');
      const msgEl = document.getElementById('loginResetMsg');
      const btn = document.getElementById('loginResetBtn');
      const email = (input.value || '').trim();
      if (btn && btn.disabled) return; // re-entrant Enter while sending
      errEl.style.display = 'none';
      msgEl.hidden = true;
      if (!email) {
        errEl.textContent = 'Enter your admin email address.';
        errEl.style.display = 'block';
        input.focus();
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
      try {
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, user_type: 'admin' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          errEl.textContent = data.error || 'We could not send the reset email. Please try again.';
          errEl.style.display = 'block';
          return;
        }
        // Same wording as the storefront: no account enumeration, but say
        // where to look — spam folder included.
        msgEl.innerHTML = '<strong>Reset link sent.</strong>If an admin account exists for ' + esc(email) +
          ', the email is on its way. It can take a minute — check your inbox and the spam folder.';
        msgEl.hidden = false;
      } catch (err) {
        errEl.textContent = 'Connection error. Please try again.';
        errEl.style.display = 'block';
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Send Reset Link'; }
      }
    }

    async function handleLogin() {
      const email = document.getElementById('loginEmail').value.trim();
      const password = document.getElementById('loginPassword').value;
      const btn = document.getElementById('loginBtn');
      const errEl = document.getElementById('loginError');
      if (btn.disabled) return; // re-entrant Enter while a login is in flight

      if (!email || !password) {
        errEl.textContent = 'Please enter email and password.';
        errEl.style.display = 'block';
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Signing in...';
      errEl.style.display = 'none';

      try {
        // NOTE: first-run bootstrap is NOT automatic — POST /api/admin/setup is
        // disabled unless ALLOW_ADMIN_SETUP=true (prevents first-visitor admin takeover).
        const res = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });

        if (res.ok) {
          checkAuth();
        } else {
          const data = await res.json();
          if (res.status === 429) {
            const retryAfter = res.headers && typeof res.headers.get === 'function'
              ? Number(res.headers.get('Retry-After'))
              : 0;
            let retryText = '';
            if (Number.isFinite(retryAfter) && retryAfter > 0) {
              if (retryAfter >= 60) {
                const minutes = Math.ceil(retryAfter / 60);
                retryText = ` Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
              } else {
                retryText = ` Try again in ${retryAfter} second${retryAfter === 1 ? '' : 's'}.`;
              }
            }
            errEl.textContent = 'Too many attempts. Please try again later.' + retryText;
          } else {
            errEl.textContent = data.error || 'Login failed.';
          }
          errEl.style.display = 'block';
        }
      } catch (err) {
        errEl.textContent = 'Connection error. Make sure the server is running.';
        errEl.style.display = 'block';
      }

      btn.disabled = false;
      btn.textContent = 'Sign In';
    }

    async function handleLogout() {
      try {
        // Make sure a CSRF token exists first (the no-store /api/csrf endpoint),
        // otherwise a 403 keeps the admin stuck in a half-logged-in state.
        await ensureCsrfToken();
        const res = await fetch('/api/admin/logout', { method: 'POST' });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          showAdminToast(data.error || 'Logout failed. Please try again.', 'error');
          return;
        }
        showLogin();
      } catch (err) {
        showAdminToast('Connection error. Please try again.', 'error');
      }
    }

    // ================================================================
    // CHANGE PASSWORD
    // ================================================================
    function openChangePasswordModal() {
      const modal = document.getElementById('changePwModal');
      modal._previousFocus = document.activeElement;
      modal.style.display = 'flex';
      // Enter submits from any field (bound once; the modal lives after the script)
      if (!modal._enterBound) {
        modal._enterBound = true;
        modal.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handleChangePassword(); } });
      }
      document.getElementById('changePwError').style.display = 'none';
      document.getElementById('currentPw').value = '';
      document.getElementById('newPw').value = '';
      document.getElementById('confirmPw').value = '';
      document.getElementById('currentPw').focus();
    }
    function closeChangePasswordModal() {
      document.getElementById('changePwModal').style.display = 'none';
      document.getElementById('changePwModal')._previousFocus?.focus();
    }
    async function handleChangePassword() {
      const cur = document.getElementById('currentPw').value;
      const nw = document.getElementById('newPw').value;
      const confirm = document.getElementById('confirmPw').value;
      const errEl = document.getElementById('changePwError');
      if (!cur || !nw || !confirm) {
        errEl.textContent = 'All fields are required.';
        errEl.style.display = 'block';
        return;
      }
      if (nw.length < 14) {
        errEl.textContent = 'New password must be at least 14 characters.';
        errEl.style.display = 'block';
        return;
      }
      if (nw !== confirm) {
        errEl.textContent = 'New passwords do not match.';
        errEl.style.display = 'block';
        return;
      }
      try {
        const res = await fetch('/api/admin/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword: cur, newPassword: nw })
        });
        const data = await res.json();
        if (res.ok) {
          closeChangePasswordModal();
          showAdminToast('Password updated successfully!', 'success');
        } else {
          errEl.textContent = data.error || 'Failed to change password.';
          errEl.style.display = 'block';
        }
      } catch (e) {
        errEl.textContent = 'Connection error.';
        errEl.style.display = 'block';
      }
    }

    // Enter on the sign-in form is native now (the card is a real <form>, so
    // the browser submits it). The old per-field keydown handlers were removed
    // with the divs — a keydown handler plus a form submit would post the same
    // credentials twice against the login rate limit.

    // ================================================================
    // PRODUCTS
    // ================================================================
    async function loadProducts() {
      const listEl = document.getElementById('productList');
      if (!products.length) setListLoading(listEl, skeletonRows(5));
      try {
        // Admin-only endpoint: the public catalog omits internal columns such
        // as unit_cost, which the edit form and the P&L need.
        const res = await fetch('/api/admin/products?_=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) throw new Error('Products request failed');
        const data = await res.json();
        if (!Array.isArray(data)) throw new Error('Unexpected products payload');
        products = data;
        const currentIds = new Set(products.map(p => Number(p.id)));
        selectedProductIds = new Set([...selectedProductIds].filter(id => currentIds.has(Number(id))));
        filterProducts();
      } catch (err) {
        document.getElementById('productList').innerHTML = '<div class="empty-state">Failed to load products. <button type="button" data-action="load-products">Retry</button></div>';
      } finally {
        clearListBusy(document.getElementById('productList'));
      }
    }

    function updateProductSelectionUI() {
      const count = selectedProductIds.size;
      const countEl = document.getElementById('selectedProductCount');
      const deleteBtn = document.getElementById('bulkDeleteProductsBtn');
      const selectVisible = document.getElementById('selectVisibleProducts');
      if (countEl) countEl.textContent = count + ' selected';
      if (deleteBtn) {
        deleteBtn.disabled = count === 0;
        deleteBtn.textContent = 'Delete selected (' + count + ')';
      }
      if (selectVisible) {
        const selectedVisible = visibleProductIds.filter(id => selectedProductIds.has(id)).length;
        selectVisible.checked = visibleProductIds.length > 0 && selectedVisible === visibleProductIds.length;
        selectVisible.indeterminate = selectedVisible > 0 && selectedVisible < visibleProductIds.length;
        selectVisible.disabled = visibleProductIds.length === 0;
      }
    }

    function toggleProductSelection(id, checked) {
      const productId = Number(id);
      if (checked) selectedProductIds.add(productId);
      else selectedProductIds.delete(productId);
      updateProductSelectionUI();
    }

    function toggleSelectVisibleProducts(checked) {
      visibleProductIds.forEach(id => {
        if (checked) selectedProductIds.add(id);
        else selectedProductIds.delete(id);
      });
      renderProductList(products.filter(p => visibleProductIds.includes(Number(p.id))));
    }

    function deleteSelectedProducts() {
      const ids = [...selectedProductIds];
      if (!ids.length) return;
      askAdminConfirm('Delete ' + ids.length + ' selected product' + (ids.length === 1 ? '' : 's') + '? This cannot be undone.',
        () => deleteSelectedProductsConfirmed(ids), 'Delete products');
    }
    async function deleteSelectedProductsConfirmed(ids) {
      const button = document.getElementById('bulkDeleteProductsBtn');
      btnLoading(button, true, 'Deleting…');
      try {
        const res = await fetch('/api/products/batch', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status !== 401) showAdminToast(data.error || 'Failed to delete selected products.', 'error');
          if (res.status === 409) await loadProducts();
          return;
        }
        const deleted = new Set((data.deletedIds || ids).map(Number));
        deleted.forEach(id => selectedProductIds.delete(id));
        await loadProducts();
        refreshStatsIfNeeded();
      } catch (err) {
        showAdminToast('Connection error while deleting selected products.', 'error');
      } finally {
        btnLoading(button, false);
        updateProductSelectionUI();
      }
    }

    function renderProductList(list2) {
      const arr = list2 || products;
      const list = document.getElementById('productList');
      visibleProductIds = arr.map(p => Number(p.id));
      if (arr.length === 0) {
        list.innerHTML = `
          <div class="product-row header-row">
            <span></span><span></span><span>Name</span><span>Price</span><span>Category</span><span>Stock</span><span>Actions</span>
          </div>
          <div class="empty-state">${products.length ? "No products match your filters." : "No products yet. Add your first product!"}</div>
        `;
        updateProductSelectionUI();
        return;
      }

      let html = `
        <div class="product-row header-row">
          <span></span><span></span><span>Name</span><span>Price</span><span>Category</span><span>Stock</span><span>Actions</span>
        </div>
      `;

      arr.forEach(p => {
        const thumbSrc = p.front_image || '';
        const catLabel = (CATEGORY_OPTIONS.find(c => c.value === p.category) || {}).label || p.category;
        const available = p.in_stock && (p.stock_qty == null || Number(p.stock_qty) > 0);
        const stockLabel = available ? 'In Stock' : 'Sold Out';
        const stockClass = available ? 'active' : '';
        const qtyText = p.size_stock
          ? Object.entries(p.size_stock).map(([size, qty]) => `${esc(size)} ${qty}`).join(' · ')
          : ((p.stock_qty != null && p.stock_qty !== '') ? p.stock_qty : '—');
        const isSelected = selectedProductIds.has(Number(p.id));

        html += `
          <div class="product-row" data-id="${p.id}">
            <input class="product-select" type="checkbox" aria-label="Select ${esc(p.name)}" ${isSelected ? 'checked' : ''} data-change="product-select" data-id="${p.id}" />
            <div class="thumb">
              ${thumbSrc ? `<img src="${esc(thumbSrc)}" alt="${esc(p.name)}" />` : '—'}
            </div>
            <div class="product-name-cell">
              <div class="p-name">${esc(p.name)}</div>
              ${available ? '' : '<span class="product-sold-out-badge">Sold Out</span>'}
            </div>
            <div class="p-price">${fmtRs(p.sale_price || p.price)}</div>
            <div class="p-category">${esc(catLabel)}</div>
            <div class="stock-toggle">
              <button class="toggle-switch ${stockClass}" data-action="toggle-stock" data-id="${p.id}" aria-label="${available ? 'Mark Sold Out' : 'Mark In Stock'}: ${esc(p.name)}" aria-pressed="${available}" title="${available ? 'Mark Sold Out without deleting' : 'Mark In Stock after restocking'}"></button>
              <span class="stock-label">${stockLabel}</span>
              <span class="stock-qty-display" data-action="start-stock-edit" data-id="${p.id}" title="${p.size_stock ? 'Click to edit stock for each size' : 'Click to edit stock quantity'}">${qtyText}</span>
            </div>
            <div class="actions">
              <button data-action="edit-product" data-id="${p.id}">Edit</button>
              <button class="delete-btn" data-action="delete-product" data-id="${p.id}">Delete</button>
            </div>
          </div>
        `;
      });

      list.innerHTML = html;
      updateProductSelectionUI();
    }

    // ================================================================
    // STOCK TOGGLE
    // ================================================================
    async function toggleStock(id) {
      try {
        const res = await fetch('/api/products/' + id + '/stock', { method: 'PATCH' });
        if (res.ok) {
          const data = await res.json();
          const p = products.find(x => x.id === id);
          if (p) p.in_stock = data.in_stock;
          await loadProducts();
        } else {
          const data = await res.json().catch(() => ({}));
          showAdminToast(data.error || 'Failed to toggle stock.', 'error');
        }
      } catch (err) {
        showAdminToast('Failed to toggle stock.', 'error');
      }
    }

    // ================================================================
    // DELETE PRODUCT
    // ================================================================
    function deleteProduct(id) {
      askAdminConfirm('Delete this product? This cannot be undone.', () => deleteProductConfirmed(id), 'Delete product');
    }
    async function deleteProductConfirmed(id) {
      try {
        const res = await fetch('/api/products/' + id, { method: 'DELETE' });
        if (res.ok) {
          selectedProductIds.delete(Number(id));
          await loadProducts();
          refreshStatsIfNeeded();
        } else {
          showAdminToast('Failed to delete product.', 'error');
        }
      } catch (err) {
        showAdminToast('Failed to delete product.', 'error');
      }
    }

    // ================================================================
    // EDIT PRODUCT (pre-fill form)
    // ================================================================
    function editProduct(id) {
      const p = products.find(x => x.id === id);
      if (!p) return;
      // Clear any in-progress Add-Product state first (pending image blob, stale
      // previews from the previous product, leftover success/error banners) —
      // otherwise an abandoned image upload silently overwrites this product.
      resetForm();

      document.getElementById('editId').value = p.id;
      document.getElementById('prodName').value = p.name;
      document.getElementById('prodCategory').value = p.category;
      document.getElementById('prodFit').value = p.fit || '';
      document.getElementById('prodPrice').value = p.price;
      document.getElementById('prodSalePrice').value = p.sale_price || '';
      document.getElementById('prodUnitCost').value = p.unit_cost || '';
      document.getElementById('prodDesc').value = p.description || '';
      document.getElementById('prodFabricCare').value = p.fabric_care || '';
      document.getElementById('prodFitGuide').value = p.fit_guide || '';

      // Sizes and stock. A product tracked per size shows each size's count. A
      // legacy single count shows on its only size; with several sizes it stays
      // shared until each size is entered.
      const productSizes = (p.sizes && p.sizes.length) ? p.sizes : ['L'];
      setFormSizes(productSizes);
      const legacyCount = (p.stock_qty != null && p.stock_qty !== '') ? Number(p.stock_qty) : null;
      if (p.size_stock) {
        renderSizeStockInputs(p.size_stock, '');
      } else if (productSizes.length === 1) {
        renderSizeStockInputs({ [productSizes[0]]: legacyCount }, '');
      } else {
        renderSizeStockInputs({}, legacyCount != null ? `This product has ${legacyCount} units shared across all sizes. Enter a count for each size to split it.` : '');
      }

      // Show the advanced fields when editing
      document.getElementById('extraFields').classList.add('show');

      // Front image preview (existing image)
      const frontPreview = document.getElementById('frontPreview');
      if (p.front_image) {
        frontPreview.innerHTML = `<img src="${esc(p.front_image)}" alt="Front" />`;
        frontPreview.classList.add('show');
        document.getElementById('frontUploadArea').classList.add('has-image');
        document.getElementById('frontIdle').style.display = 'none';
        document.getElementById('formImgChange').style.display = 'inline-block';
      }

      if (p.back_image) {
        document.getElementById('backPreview').innerHTML = `<img src="${esc(p.back_image)}" alt="Back" />`;
        document.getElementById('backUploadArea').classList.add('has-image');
      }

      // Existing gallery photos: editable like new ones — the × on a photo
      // drops it, and the save sends the removals to the server.
      originalExtraUrls = (Array.isArray(p.extra_images) ? p.extra_images : []).filter(Boolean);
      extraImageItems = originalExtraUrls.map(url => ({ url, blob: null }));
      renderExtraPreviews();

      // Optional product options: Colors, Designs, Custom Size
      loadProductOptionsIntoForm(p);

      document.getElementById('saveBtn').textContent = 'Update Product';
      document.getElementById('cancelBtn').style.display = 'block';
      switchSection('add');
      window.scrollTo({ top: 0, behavior: 'auto' });
    }

    // ================================================================
    // PRODUCT SIZES + PER-SIZE STOCK (product form)
    // ================================================================
    const STANDARD_SIZES = ['S', 'M', 'L', 'XL', 'XXL'];

    function selectedSizes() {
      return Array.from(document.querySelectorAll('#prodSizeChips .size-chip[aria-pressed="true"]')).map(b => b.dataset.size);
    }
    // Chips for the standard sizes plus any size the product already has (e.g. "One Size").
    function setFormSizes(sizes) {
      const all = [...STANDARD_SIZES];
      sizes.forEach(sz => { if (!all.includes(sz)) all.push(sz); });
      document.getElementById('prodSizeChips').innerHTML = all.map(sz =>
        `<button type="button" class="size-chip" data-size="${esc(sz)}" aria-pressed="${sizes.includes(sz)}">${esc(sz)}</button>`
      ).join('');
    }
    // Read the typed quantities so they survive a re-render.
    function readSizeStockInputs() {
      const values = {};
      document.querySelectorAll('#prodSizeStock input[data-size]').forEach(inp => { values[inp.dataset.size] = inp.value.trim(); });
      return values;
    }
    function renderSizeStockInputs(values, note) {
      const grid = document.getElementById('prodSizeStock');
      const sizes = selectedSizes();
      grid.innerHTML = sizes.length
        ? sizes.map(sz => {
            const v = values[sz];
            const shown = (v === undefined || v === null) ? '' : String(v);
            return `<label class="size-stock-cell"><span>${esc(sz)}</span><input type="number" min="0" step="1" inputmode="numeric" data-size="${esc(sz)}" value="${esc(shown)}" placeholder="e.g. 10" /></label>`;
          }).join('')
        : '<div class="size-stock-empty">Pick at least one size.</div>';
      document.getElementById('prodSizeStockNote').textContent = note || 'Real inventory count for each size. Drives the "Only N left" badges. Leave every box empty if you are not tracking stock yet.';
    }
    // Whole-number check for a typed quantity; returns the number or null.
    function parseSizeQty(text) {
      if (!/^\d+$/.test(text)) return null;
      return Number(text);
    }
    document.getElementById('prodSizeChips').addEventListener('click', (e) => {
      const chip = e.target.closest('.size-chip');
      if (!chip) return;
      chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
      renderSizeStockInputs(readSizeStockInputs(), '');
      renderAdminColorStockMatrix();
    });

    // ================================================================
    // OPTIONAL PRODUCT OPTIONS (Colors, Designs, Custom Size)
    // ================================================================
    let formColorsState = [];
    let formDesignsState = [];
    let formCustomFieldsState = [];
    let formColorSizeStockState = {};
    let formOptionImageVariants = {};
    let optionUploadInFlight = 0;
    const openComboDesignIds = new Set();

    function safeAdminHex(hex) {
      const clean = String(hex || '').trim();
      return /^#[0-9A-Fa-f]{6}$/.test(clean) ? clean.toUpperCase() : '#1A1815';
    }

    function renderAdminColorDotSvg(hex, colorId) {
      const fill = safeAdminHex(hex);
      const cidAttr = colorId ? ` data-swatch-for-color="${esc(colorId)}"` : '';
      return `<svg class="color-dot-sm"${cidAttr} viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10.5" fill="${fill}" stroke="rgba(26,24,21,0.28)" stroke-width="1.5"/></svg>`;
    }

    function hasComboImages(entry) {
      if (!entry || typeof entry !== 'object') return false;
      return Boolean(entry.front_image || entry.back_image || (Array.isArray(entry.extra_images) && entry.extra_images.length));
    }

    function countConfiguredCombos(d) {
      if (!d || !d.color_images || typeof d.color_images !== 'object') return 0;
      return formColorsState.reduce((acc, c) => acc + (hasComboImages(d.color_images[c.id]) ? 1 : 0), 0);
    }

    function snapshotOpenComboDetails() {
      document.querySelectorAll('#adminDesignsList details.design-combo-details[data-design-id]').forEach(det => {
        const id = det.dataset.designId;
        if (!id) return;
        if (det.open) openComboDesignIds.add(id);
        else openComboDesignIds.delete(id);
      });
    }

    function syncLiveColorLabelsAndSwatches() {
      formColorsState.forEach((c, idx) => {
        const fill = safeAdminHex(c.hex);
        const label = c.name && c.name.trim() ? c.name.trim() : `Color ${idx + 1}`;
        document.querySelectorAll(`svg[data-swatch-for-color="${CSS.escape(c.id)}"] circle`).forEach(circle => {
          circle.setAttribute('fill', fill);
        });
        document.querySelectorAll(`[data-label-for-color="${CSS.escape(c.id)}"]`).forEach(span => {
          span.textContent = label;
        });
      });
    }

    function syncLiveDesignComboSummary(idx) {
      const d = formDesignsState[idx];
      if (!d) return;
      const summaryName = document.querySelector(`#adminDesignsList [data-design-summary-name="${idx}"]`);
      if (summaryName) summaryName.textContent = d.name && d.name.trim() ? d.name.trim() : `Design ${idx + 1}`;
    }

    function mintLocalOptionId(prefix) {
      return prefix + '_' + Math.random().toString(36).slice(2, 10);
    }

    function resetProductOptionsState() {
      formColorsState = [];
      formDesignsState = [];
      formCustomFieldsState = [];
      formColorSizeStockState = {};
      formOptionImageVariants = {};
      openComboDesignIds.clear();
      const cEn = document.getElementById('prodColorsEnabled');
      const cReq = document.getElementById('prodColorsRequired');
      const cStk = document.getElementById('prodColorStockEnabled');
      const dEn = document.getElementById('prodDesignsEnabled');
      const dReq = document.getElementById('prodDesignsRequired');
      const csEn = document.getElementById('prodCustomSizeEnabled');
      const csStk = document.getElementById('prodCustomSizeStock');
      if (cEn) cEn.checked = false;
      if (cReq) cReq.checked = false;
      if (cStk) cStk.checked = false;
      if (dEn) dEn.checked = false;
      if (dReq) dReq.checked = false;
      if (csEn) csEn.checked = false;
      if (csStk) csStk.value = '';
      syncAdminOptionVisibility();
      renderAdminColors();
      renderAdminDesigns();
      renderAdminCustomFields();
      renderAdminColorStockMatrix();
    }

    function loadProductOptionsIntoForm(p) {
      formColorsState = (Array.isArray(p.colors) ? p.colors : []).map(c => ({
        id: c.id || mintLocalOptionId('clr'),
        name: c.name || '',
        hex: c.hex || '#1A1815',
        front_image: c.front_image || null,
        back_image: c.back_image || null,
        extra_images: Array.isArray(c.extra_images) ? [...c.extra_images] : []
      }));
      formDesignsState = (Array.isArray(p.designs) ? p.designs : []).map(d => {
        const comboCopy = {};
        if (d.color_images && typeof d.color_images === 'object') {
          for (const [cid, entry] of Object.entries(d.color_images)) {
            if (!entry) continue;
            comboCopy[cid] = {
              front_image: entry.front_image || null,
              back_image: entry.back_image || null,
              extra_images: Array.isArray(entry.extra_images) ? [...entry.extra_images] : []
            };
          }
        }
        return {
          id: d.id || mintLocalOptionId('dsn'),
          name: d.name || '',
          thumbnail: d.thumbnail || null,
          front_image: d.front_image || null,
          back_image: d.back_image || null,
          extra_images: Array.isArray(d.extra_images) ? [...d.extra_images] : [],
          color_images: comboCopy
        };
      });
      formCustomFieldsState = (Array.isArray(p.custom_size_fields) ? p.custom_size_fields : []).map(f => ({
        id: f.id || mintLocalOptionId('fld'),
        label: f.label || '',
        unit: f.unit === 'cm' ? 'cm' : 'in',
        min: f.min != null ? String(f.min) : '',
        max: f.max != null ? String(f.max) : '',
        required: f.required !== false,
        helper: f.helper || ''
      }));
      formColorSizeStockState = {};
      if (p.color_size_stock && typeof p.color_size_stock === 'object') {
        for (const [cid, bySz] of Object.entries(p.color_size_stock)) {
          formColorSizeStockState[cid] = {};
          for (const [sz, q] of Object.entries(bySz || {})) {
            formColorSizeStockState[cid][sz] = q != null ? String(q) : '';
          }
        }
      }
      openComboDesignIds.clear();
      formDesignsState.forEach(d => {
        if (countConfiguredCombos(d) > 0) openComboDesignIds.add(d.id);
      });
      formOptionImageVariants = (p.image_variants && typeof p.image_variants === 'object') ? { ...p.image_variants } : {};
      document.getElementById('prodColorsEnabled').checked = Boolean(p.colors_enabled);
      document.getElementById('prodColorsRequired').checked = Boolean(p.colors_required);
      document.getElementById('prodColorStockEnabled').checked = Boolean(p.color_stock_enabled);
      document.getElementById('prodDesignsEnabled').checked = Boolean(p.designs_enabled);
      document.getElementById('prodDesignsRequired').checked = Boolean(p.designs_required);
      document.getElementById('prodCustomSizeEnabled').checked = Boolean(p.custom_size_enabled);
      document.getElementById('prodCustomSizeStock').value = p.custom_size_stock_qty != null ? String(p.custom_size_stock_qty) : '';
      syncAdminOptionVisibility();
      renderAdminColors();
      renderAdminDesigns();
      renderAdminCustomFields();
      renderAdminColorStockMatrix();
    }

    function syncAdminOptionVisibility() {
      const cOn = document.getElementById('prodColorsEnabled').checked;
      const csOn = cOn && document.getElementById('prodColorStockEnabled').checked;
      const dOn = document.getElementById('prodDesignsEnabled').checked;
      const custOn = document.getElementById('prodCustomSizeEnabled').checked;
      document.getElementById('adminColorsBody').hidden = !cOn;
      document.getElementById('adminColorStockBlock').hidden = !csOn;
      document.getElementById('adminDesignsBody').hidden = !dOn;
      document.getElementById('adminCustomSizeBody').hidden = !custOn;
    }

    ['prodColorsEnabled', 'prodColorStockEnabled', 'prodDesignsEnabled', 'prodCustomSizeEnabled'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', () => {
        if (id === 'prodColorsEnabled' && el.checked && !formColorsState.length) addColorOption();
        if (id === 'prodDesignsEnabled' && el.checked && !formDesignsState.length) addDesignOption();
        if (id === 'prodCustomSizeEnabled' && el.checked && !formCustomFieldsState.length) addCustomFieldOption();
        syncAdminOptionVisibility();
        renderAdminColorStockMatrix();
      });
    });

    function snapshotColorStockInputs() {
      document.querySelectorAll('#adminColorStockGrid input[data-color-id][data-size]').forEach(inp => {
        const cid = inp.dataset.colorId;
        const sz = inp.dataset.size;
        if (!formColorSizeStockState[cid]) formColorSizeStockState[cid] = {};
        formColorSizeStockState[cid][sz] = inp.value.trim();
      });
    }

    function renderAdminColorStockMatrix() {
      const grid = document.getElementById('adminColorStockGrid');
      if (!grid) return;
      snapshotColorStockInputs();
      const sizes = selectedSizes();
      if (!formColorsState.length) {
        grid.innerHTML = '<div class="size-stock-empty">Add at least one color above to set stock per color.</div>';
        return;
      }
      if (!sizes.length) {
        grid.innerHTML = '<div class="size-stock-empty">Select at least one standard size above.</div>';
        return;
      }
      grid.innerHTML = formColorsState.map((c, cIdx) => {
        const bySz = formColorSizeStockState[c.id] || {};
        const cells = sizes.map(sz => {
          const val = bySz[sz] !== undefined ? bySz[sz] : '0';
          return `<label class="size-stock-cell"><span>${esc(sz)}</span><input type="number" min="0" step="1" inputmode="numeric" data-color-id="${esc(c.id)}" data-size="${esc(sz)}" value="${esc(val)}" placeholder="0" /></label>`;
        }).join('');
        const cLabel = c.name && c.name.trim() ? c.name.trim() : `Color ${cIdx + 1}`;
        return `<div class="color-stock-row">
          <div class="color-stock-head">${renderAdminColorDotSvg(c.hex, c.id)}<span data-label-for-color="${esc(c.id)}">${esc(cLabel)}</span></div>
          <div class="size-stock-grid">${cells}</div>
        </div>`;
      }).join('');
    }

    function renderSingleSlotHtml(kind, idx, slot, url, label, comboColorId) {
      const cAttr = comboColorId ? ` data-combo-color="${esc(comboColorId)}"` : '';
      const thumb = url
        ? `<div class="opt-slot-thumb"><img src="${esc(url)}" alt="" /><button type="button" data-action="opt-clear-img" data-kind="${esc(kind)}" data-idx="${idx}" data-slot="${esc(slot)}"${cAttr} aria-label="Remove ${esc(label)}">×</button></div>`
        : '<span class="hint hint-muted">None</span>';
      return `<div class="opt-slot">
        <div class="opt-slot-head"><span>${esc(label)}</span></div>
        <div class="opt-slot-preview">${thumb}</div>
        <label class="opt-upload-btn">Upload<input type="file" accept="image/jpeg,image/png,image/gif,image/webp" data-opt-upload="${esc(kind)}" data-idx="${idx}" data-slot="${esc(slot)}"${cAttr} /></label>
      </div>`;
    }

    function renderExtraSlotHtml(kind, idx, urls, comboColorId) {
      const list = Array.isArray(urls) ? urls : [];
      const cAttr = comboColorId ? ` data-combo-color="${esc(comboColorId)}"` : '';
      const thumbs = list.length
        ? list.map((u, eIdx) => `<div class="opt-slot-thumb"><img src="${esc(u)}" alt="" /><button type="button" data-action="opt-remove-extra" data-kind="${esc(kind)}" data-idx="${idx}" data-extra-idx="${eIdx}"${cAttr} aria-label="Remove gallery image ${eIdx + 1}">×</button></div>`).join('')
        : '<span class="hint hint-muted">Up to 4</span>';
      return `<div class="opt-slot">
        <div class="opt-slot-head"><span>Gallery (${list.length}/4)</span></div>
        <div class="opt-slot-preview">${thumbs}</div>
        ${list.length < 4 ? `<label class="opt-upload-btn">+ Add<input type="file" accept="image/jpeg,image/png,image/gif,image/webp" multiple data-opt-upload="${esc(kind)}" data-idx="${idx}" data-slot="extra_images"${cAttr} /></label>` : ''}
      </div>`;
    }

    function renderAdminColors() {
      const wrap = document.getElementById('adminColorsList');
      if (!wrap) return;
      snapshotColorStockInputs();
      if (!formColorsState.length) {
        wrap.innerHTML = '<div class="size-stock-empty">No colors added yet.</div>';
        return;
      }
      wrap.innerHTML = formColorsState.map((c, idx) => `
        <div class="opt-card" data-color-idx="${idx}">
          <div class="opt-card-top">
            <input type="text" maxlength="40" placeholder="Color name (e.g. Obsidian Black)" value="${esc(c.name)}" data-opt-field="color-name" data-idx="${idx}" aria-label="Color name" />
            <div class="opt-hex-group">
              <input type="color" value="${/^#[0-9A-Fa-f]{6}$/.test(c.hex) ? esc(c.hex) : '#1A1815'}" data-opt-field="color-picker" data-idx="${idx}" aria-label="Swatch color picker" />
              <input type="text" maxlength="7" value="${esc(c.hex)}" data-opt-field="color-hex" data-idx="${idx}" placeholder="#1A1815" aria-label="Hex color code" />
            </div>
            <div class="opt-card-actions">
              <button type="button" class="opt-icon-btn" data-action="move-color" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} aria-label="Move color up">↑</button>
              <button type="button" class="opt-icon-btn" data-action="move-color" data-idx="${idx}" data-dir="1" ${idx === formColorsState.length - 1 ? 'disabled' : ''} aria-label="Move color down">↓</button>
              <button type="button" class="opt-icon-btn opt-danger" data-action="remove-color" data-idx="${idx}" aria-label="Delete color">Delete</button>
            </div>
          </div>
          <div class="opt-media-row">
            ${renderSingleSlotHtml('color', idx, 'front_image', c.front_image, 'Front Image')}
            ${renderSingleSlotHtml('color', idx, 'back_image', c.back_image, 'Back Image')}
            ${renderExtraSlotHtml('color', idx, c.extra_images)}
          </div>
        </div>
      `).join('');
    }

    function renderAdminDesigns() {
      const wrap = document.getElementById('adminDesignsList');
      if (!wrap) return;
      snapshotOpenComboDetails();
      if (!formDesignsState.length) {
        wrap.innerHTML = '<div class="size-stock-empty">No designs added yet.</div>';
        return;
      }
      wrap.innerHTML = formDesignsState.map((d, idx) => {
        const configuredCount = countConfiguredCombos(d);
        const isOpen = openComboDesignIds.has(d.id) || configuredCount > 0;
        const designLabel = d.name && d.name.trim() ? d.name.trim() : `Design ${idx + 1}`;
        const countBadge = configuredCount > 0
          ? ` <span class="design-combo-badge active">${configuredCount} color${configuredCount > 1 ? 's' : ''} customized</span>`
          : ' <span class="design-combo-badge">Optional</span>';
        const comboSection = formColorsState.length ? `
          <details class="design-combo-details" data-design-id="${esc(d.id)}"${isOpen ? ' open' : ''}>
            <summary>Color-specific photos for "<span data-design-summary-name="${idx}">${esc(designLabel)}</span>"${countBadge}</summary>
            <p class="design-combo-hint">Upload photos below when this design looks different on a specific color. Any color left empty falls back to the design or color photos above.</p>
            <div class="design-combo-list">
              ${formColorsState.map((c, cIdx) => {
                const entry = (d.color_images && d.color_images[c.id]) || { front_image: null, back_image: null, extra_images: [] };
                const cLabel = c.name && c.name.trim() ? c.name.trim() : `Color ${cIdx + 1}`;
                const customized = hasComboImages(entry);
                return `<div class="design-combo-item${customized ? ' has-override' : ''}" data-combo-card="${esc(c.id)}">
                  <div class="design-combo-item-head">
                    <div class="color-stock-head">${renderAdminColorDotSvg(c.hex, c.id)}<span data-label-for-color="${esc(c.id)}">${esc(cLabel)}</span></div>
                    ${customized ? `<button type="button" class="opt-icon-btn opt-danger" data-action="clear-design-combo" data-idx="${idx}" data-combo-color="${esc(c.id)}">Reset color override</button>` : '<span class="hint hint-muted">Uses default design/color photo</span>'}
                  </div>
                  <div class="opt-media-row">
                    ${renderSingleSlotHtml('design-combo', idx, 'front_image', entry.front_image, 'Front', c.id)}
                    ${renderSingleSlotHtml('design-combo', idx, 'back_image', entry.back_image, 'Back', c.id)}
                    ${renderExtraSlotHtml('design-combo', idx, entry.extra_images, c.id)}
                  </div>
                </div>`;
              }).join('')}
            </div>
          </details>` : '';
        return `
        <div class="opt-card" data-design-idx="${idx}">
          <div class="opt-card-top">
            <input type="text" maxlength="40" placeholder="Design name (e.g. Oni Backprint)" value="${esc(d.name)}" data-opt-field="design-name" data-idx="${idx}" aria-label="Design name" />
            <div class="opt-card-actions">
              <button type="button" class="opt-icon-btn" data-action="move-design" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} aria-label="Move design up">↑</button>
              <button type="button" class="opt-icon-btn" data-action="move-design" data-idx="${idx}" data-dir="1" ${idx === formDesignsState.length - 1 ? 'disabled' : ''} aria-label="Move design down">↓</button>
              <button type="button" class="opt-icon-btn opt-danger" data-action="remove-design" data-idx="${idx}" data-label="Delete design" aria-label="Delete design">Delete</button>
            </div>
          </div>
          <div class="opt-media-row">
            ${renderSingleSlotHtml('design', idx, 'thumbnail', d.thumbnail, 'Button Thumbnail')}
            ${renderSingleSlotHtml('design', idx, 'front_image', d.front_image, 'Front Image')}
            ${renderSingleSlotHtml('design', idx, 'back_image', d.back_image, 'Back Image')}
            ${renderExtraSlotHtml('design', idx, d.extra_images)}
          </div>
          ${comboSection}
        </div>`;
      }).join('');
    }

    function renderAdminCustomFields() {
      const wrap = document.getElementById('adminCustomFieldsList');
      if (!wrap) return;
      if (!formCustomFieldsState.length) {
        wrap.innerHTML = '<div class="size-stock-empty">No measurement fields yet — customers can still select Custom size, or add fields like Chest, Length, Shoulder, Waist, Inseam.</div>';
        return;
      }
      wrap.innerHTML = formCustomFieldsState.map((f, idx) => `
        <div class="opt-card" data-field-idx="${idx}">
          <div class="custom-field-grid">
            <div>
              <label>Field Label *</label>
              <input type="text" maxlength="60" placeholder="e.g. Chest, Length, Waist" value="${esc(f.label)}" data-opt-field="cf-label" data-idx="${idx}" />
            </div>
            <div>
              <label>Unit</label>
              <select data-opt-field="cf-unit" data-idx="${idx}">
                <option value="in"${f.unit === 'in' ? ' selected' : ''}>in</option>
                <option value="cm"${f.unit === 'cm' ? ' selected' : ''}>cm</option>
              </select>
            </div>
            <div>
              <label>Min</label>
              <input type="number" step="0.1" min="0" max="1000" placeholder="Optional" value="${esc(f.min)}" data-opt-field="cf-min" data-idx="${idx}" />
            </div>
            <div>
              <label>Max</label>
              <input type="number" step="0.1" min="0.1" max="1000" placeholder="Optional" value="${esc(f.max)}" data-opt-field="cf-max" data-idx="${idx}" />
            </div>
          </div>
          <div class="opt-card-top">
            <input type="text" maxlength="160" placeholder="Helper note (optional, e.g. Measure pit-to-pit flat)" value="${esc(f.helper)}" data-opt-field="cf-helper" data-idx="${idx}" aria-label="Helper note" />
            <label class="opt-check-label">
              <input type="checkbox" data-opt-field="cf-required" data-idx="${idx}" ${f.required ? 'checked' : ''} />
              <span>Required</span>
            </label>
            <div class="opt-card-actions">
              <button type="button" class="opt-icon-btn" data-action="move-custom-field" data-idx="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} aria-label="Move field up">↑</button>
              <button type="button" class="opt-icon-btn" data-action="move-custom-field" data-idx="${idx}" data-dir="1" ${idx === formCustomFieldsState.length - 1 ? 'disabled' : ''} aria-label="Move field down">↓</button>
              <button type="button" class="opt-icon-btn opt-danger" data-action="remove-custom-field" data-idx="${idx}" aria-label="Delete field">Delete</button>
            </div>
          </div>
        </div>
      `).join('');
    }

    function addColorOption() {
      if (formColorsState.length >= 16) { showAdminToast('Maximum 16 colors per product.', 'error'); return; }
      formColorsState.push({
        id: mintLocalOptionId('clr'),
        name: '',
        hex: '#1A1815',
        front_image: null,
        back_image: null,
        extra_images: []
      });
      renderAdminColors();
      renderAdminDesigns();
      renderAdminColorStockMatrix();
    }
    function moveColorOption(idx, dir) {
      const target = idx + dir;
      if (target < 0 || target >= formColorsState.length) return;
      const tmp = formColorsState[idx];
      formColorsState[idx] = formColorsState[target];
      formColorsState[target] = tmp;
      renderAdminColors();
      renderAdminDesigns();
      renderAdminColorStockMatrix();
    }
    function removeColorOption(idx) {
      const removed = formColorsState.splice(idx, 1)[0];
      if (removed) delete formColorSizeStockState[removed.id];
      renderAdminColors();
      renderAdminDesigns();
      renderAdminColorStockMatrix();
    }

    function addDesignOption() {
      if (formDesignsState.length >= 16) { showAdminToast('Maximum 16 designs per product.', 'error'); return; }
      formDesignsState.push({
        id: mintLocalOptionId('dsn'),
        name: '',
        thumbnail: null,
        front_image: null,
        back_image: null,
        extra_images: [],
        color_images: {}
      });
      renderAdminDesigns();
    }
    function moveDesignOption(idx, dir) {
      const target = idx + dir;
      if (target < 0 || target >= formDesignsState.length) return;
      const tmp = formDesignsState[idx];
      formDesignsState[idx] = formDesignsState[target];
      formDesignsState[target] = tmp;
      renderAdminDesigns();
    }
    function removeDesignOption(idx) {
      formDesignsState.splice(idx, 1);
      renderAdminDesigns();
    }

    function addCustomFieldOption() {
      if (formCustomFieldsState.length >= 12) { showAdminToast('Maximum 12 custom measurement fields per product.', 'error'); return; }
      formCustomFieldsState.push({
        id: mintLocalOptionId('fld'),
        label: '',
        unit: 'in',
        min: '',
        max: '',
        required: true,
        helper: ''
      });
      renderAdminCustomFields();
    }
    function moveCustomFieldOption(idx, dir) {
      const target = idx + dir;
      if (target < 0 || target >= formCustomFieldsState.length) return;
      const tmp = formCustomFieldsState[idx];
      formCustomFieldsState[idx] = formCustomFieldsState[target];
      formCustomFieldsState[target] = tmp;
      renderAdminCustomFields();
    }
    function removeCustomFieldOption(idx) {
      formCustomFieldsState.splice(idx, 1);
      renderAdminCustomFields();
    }

    function getOptionTargetEntry(kind, idx, comboColorId) {
      if (kind === 'color') return formColorsState[idx] || null;
      if (kind === 'design') return formDesignsState[idx] || null;
      if (kind === 'design-combo') {
        const d = formDesignsState[idx];
        if (!d || !comboColorId) return null;
        if (!d.color_images) d.color_images = {};
        if (!d.color_images[comboColorId]) {
          d.color_images[comboColorId] = { front_image: null, back_image: null, extra_images: [] };
        }
        return d.color_images[comboColorId];
      }
      return null;
    }

    function clearDesignComboOverride(idx, colorId) {
      const d = formDesignsState[idx];
      if (!d || !d.color_images || !colorId) return;
      delete d.color_images[colorId];
      if (d.id) openComboDesignIds.add(d.id);
      renderAdminDesigns();
    }

    function clearOptionImage(el) {
      const entry = getOptionTargetEntry(el.dataset.kind, Number(el.dataset.idx), el.dataset.comboColor);
      if (!entry) return;
      if (el.dataset.kind === 'design-combo' && formDesignsState[Number(el.dataset.idx)]) {
        openComboDesignIds.add(formDesignsState[Number(el.dataset.idx)].id);
      }
      entry[el.dataset.slot] = null;
      renderAdminColors();
      renderAdminDesigns();
    }
    function removeOptionExtraImage(el) {
      const entry = getOptionTargetEntry(el.dataset.kind, Number(el.dataset.idx), el.dataset.comboColor);
      if (!entry || !Array.isArray(entry.extra_images)) return;
      if (el.dataset.kind === 'design-combo' && formDesignsState[Number(el.dataset.idx)]) {
        openComboDesignIds.add(formDesignsState[Number(el.dataset.idx)].id);
      }
      entry.extra_images.splice(Number(el.dataset.extraIdx), 1);
      renderAdminColors();
      renderAdminDesigns();
    }

    async function uploadSingleOptionFile(file) {
      if (!file || !file.type.startsWith('image/')) throw new Error('Choose a valid image file (JPEG, PNG, GIF, or WebP).');
      const optimized = await compressToWebP(file);
      const fd = new FormData();
      fd.append('image', optimized.blob, 'opt-' + Date.now() + '.webp');
      const res = await fetch('/api/products/option-image', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to upload option image.');
      if (data.variants) formOptionImageVariants[data.url] = data.variants;
      return data.url;
    }

    document.getElementById('productForm').addEventListener('input', (e) => {
      const el = e.target;
      const field = el.dataset && el.dataset.optField;
      if (!field) return;
      const idx = Number(el.dataset.idx);
      if (field === 'color-name' && formColorsState[idx]) {
        formColorsState[idx].name = el.value;
        syncLiveColorLabelsAndSwatches();
      } else if (field === 'color-picker' && formColorsState[idx]) {
        formColorsState[idx].hex = el.value.toUpperCase();
        const card = el.closest('.opt-card');
        const hexText = card && card.querySelector('[data-opt-field="color-hex"]');
        if (hexText) hexText.value = formColorsState[idx].hex;
        syncLiveColorLabelsAndSwatches();
      } else if (field === 'color-hex' && formColorsState[idx]) {
        formColorsState[idx].hex = el.value;
        if (/^#[0-9A-Fa-f]{6}$/.test(el.value.trim())) {
          const card = el.closest('.opt-card');
          const picker = card && card.querySelector('[data-opt-field="color-picker"]');
          if (picker) picker.value = el.value.trim();
        }
        syncLiveColorLabelsAndSwatches();
      } else if (field === 'design-name' && formDesignsState[idx]) {
        formDesignsState[idx].name = el.value;
        syncLiveDesignComboSummary(idx);
      } else if (field === 'cf-label' && formCustomFieldsState[idx]) {
        formCustomFieldsState[idx].label = el.value;
      } else if (field === 'cf-min' && formCustomFieldsState[idx]) {
        formCustomFieldsState[idx].min = el.value;
      } else if (field === 'cf-max' && formCustomFieldsState[idx]) {
        formCustomFieldsState[idx].max = el.value;
      } else if (field === 'cf-helper' && formCustomFieldsState[idx]) {
        formCustomFieldsState[idx].helper = el.value;
      }
    });

    document.getElementById('productForm').addEventListener('change', async (e) => {
      const el = e.target;
      if (el.dataset && el.dataset.optField === 'cf-unit' && formCustomFieldsState[Number(el.dataset.idx)]) {
        formCustomFieldsState[Number(el.dataset.idx)].unit = el.value === 'cm' ? 'cm' : 'in';
        return;
      }
      if (el.dataset && el.dataset.optField === 'cf-required' && formCustomFieldsState[Number(el.dataset.idx)]) {
        formCustomFieldsState[Number(el.dataset.idx)].required = el.checked;
        return;
      }
      if (el.dataset && el.dataset.optUpload) {
        const files = Array.from(el.files || []);
        el.value = '';
        if (!files.length) return;
        const kind = el.dataset.optUpload;
        const idx = Number(el.dataset.idx);
        const slot = el.dataset.slot;
        const comboColor = el.dataset.comboColor;
        const entry = getOptionTargetEntry(kind, idx, comboColor);
        if (!entry) return;
        if (kind === 'design-combo' && formDesignsState[idx] && formDesignsState[idx].id) {
          openComboDesignIds.add(formDesignsState[idx].id);
        }
        const labelBtn = el.closest('.opt-upload-btn');
        if (labelBtn) {
          labelBtn.classList.add('is-busy');
          const txtNode = Array.from(labelBtn.childNodes).find(n => n.nodeType === 3);
          if (txtNode) txtNode.textContent = 'Compressing…';
        }
        optionUploadInFlight++;
        try {
          if (slot === 'extra_images') {
            if (!Array.isArray(entry.extra_images)) entry.extra_images = [];
            const remaining = Math.max(0, 4 - entry.extra_images.length);
            for (const f of files.slice(0, remaining)) {
              const url = await uploadSingleOptionFile(f);
              entry.extra_images.push(url);
            }
          } else {
            const url = await uploadSingleOptionFile(files[0]);
            entry[slot] = url;
          }
          renderAdminColors();
          renderAdminDesigns();
          showAdminToast('Image compressed & uploaded.', 'success');
        } catch (err) {
          showAdminToast(err.message || 'Could not upload option image.', 'error');
          renderAdminColors();
          renderAdminDesigns();
        } finally {
          optionUploadInFlight = Math.max(0, optionUploadInFlight - 1);
        }
      }
    });

    function resetForm() {
      document.getElementById('editId').value = '';
      document.getElementById('productForm').reset();
      document.getElementById('extraFields').classList.remove('show');
      document.getElementById('prodCategory').value = '';
      document.getElementById('prodFit').value = 'Regular';
      document.getElementById('prodUnitCost').value = '';
      document.getElementById('backPreview').innerHTML = '          <span class="hint hint-muted">Tap to upload back view</span>';
      document.getElementById('backUploadArea').classList.remove('has-image');
      const backErr = document.getElementById('backImgError');
      if (backErr) backErr.style.display = 'none';
      clearFormImage();
      clearFormExtras();
      document.getElementById('saveBtn').textContent = 'Add Product';
      document.getElementById('cancelBtn').style.display = 'none';
      document.getElementById('formSuccess').style.display = 'none';
      document.getElementById('formError').style.display = 'none';
      currentImageFiles = { front: null, back: null };
      // Reset sizes and stock inputs to the default single size
      setFormSizes(['L']);
      renderSizeStockInputs({}, '');
      resetProductOptionsState();
      // Hide the "live in shop" confirmation card along with everything else
      document.getElementById('formLiveCard').classList.remove('show');
    }

    // ================================================================
    // UPLOAD PREVIEW
    // ================================================================
    // Back-image upload: same validation + WebP compression as the front image.
    // (The old previewUpload stored the RAW file — large camera photos could
    // exceed the 8MB upload limit, and this area had no drag & drop, so dropping
    // a file made the browser navigate away from the admin.)
    async function handleFormBackImage(file) {
      const errEl = document.getElementById('backImgError');
      errEl.style.display = 'none';
      if (!file || !file.type.startsWith('image/')) {
        errEl.textContent = 'That file type is not supported. Please choose a photo (JPEG, PNG or WebP).';
        errEl.style.display = 'block';
        return;
      }
      const input = document.getElementById('backInput');
      if (input) input.value = ''; // allow re-picking the same file later
      const preview = document.getElementById('backPreview');
      const area = document.getElementById('backUploadArea');
      const rawUrl = URL.createObjectURL(file);
      preview.innerHTML = `<img src="${rawUrl}" alt="Back preview" />`;
      area.classList.add('has-image');
      try {
        const optimized = await compressToWebP(file);
        currentImageFiles.back = optimized.blob;
        URL.revokeObjectURL(rawUrl);
        preview.innerHTML = `<img src="${URL.createObjectURL(optimized.blob)}" alt="Back preview" />`;
        const kb = Math.max(1, Math.round(optimized.blob.size / 1024));
        const type = optimized.blob.type.includes('webp') ? 'WebP' : 'JPEG';
        preview.innerHTML += `<div class="preview-meta">Optimized · ${optimized.width}px · ${type} · ${kb} KB</div>`;
      } catch (err) {
        currentImageFiles.back = null;
        URL.revokeObjectURL(rawUrl);
        preview.innerHTML = '<span class="hint hint-muted">Tap to upload back view</span>';
        area.classList.remove('has-image');
        errEl.textContent = 'Could not process that image. Please try a different photo.';
        errEl.style.display = 'block';
      }
    }

    // Simplified Add form: front-image upload (picker + drag & drop + auto-compress to WebP)
    let formImageBlob = null;

    async function handleFormFrontImage(file) {
      const errEl = document.getElementById('formImgError');
      errEl.style.display = 'none';
      if (!file || !file.type.startsWith('image/')) {
        errEl.textContent = 'That file type is not supported. Please choose a photo (JPEG, PNG or WebP).';
        errEl.style.display = 'block';
        return;
      }
      const idle = document.getElementById('frontIdle');
      const preview = document.getElementById('frontPreview');
      const changeBtn = document.getElementById('formImgChange');
      const area = document.getElementById('frontUploadArea');
      const meta = document.createElement('div');
      meta.className = 'preview-meta';

      // Immediate preview of the raw selection
      const rawUrl = URL.createObjectURL(file);
      idle.style.display = 'none';
      preview.innerHTML = `<img src="${rawUrl}" alt="Preview" />`;
      preview.classList.add('show');
      preview.appendChild(meta);
      meta.textContent = 'Optimizing…';
      changeBtn.style.display = 'inline-block';
      area.classList.add('has-image');

      try {
        const optimized = await compressToWebP(file);
        formImageBlob = optimized.blob;
        URL.revokeObjectURL(rawUrl);
        preview.innerHTML = `<img src="${URL.createObjectURL(optimized.blob)}" alt="Preview" />`;
        preview.classList.add('show');
        preview.appendChild(meta);
        const kb = Math.max(1, Math.round(optimized.blob.size / 1024));
        const type = optimized.blob.type.includes('webp') ? 'WebP' : 'JPEG';
        meta.textContent = `Optimized · ${optimized.width}px · ${type} · ${kb} KB`;
      } catch (err) {
        formImageBlob = null;
        clearFormImage();
        errEl.textContent = 'Could not process that image. Please try a different photo.';
        errEl.style.display = 'block';
      }
    }

    function clearFormImage() {
      formImageBlob = null;
      currentImageFiles.front = null;
      const input = document.getElementById('frontInput');
      if (input) input.value = '';
      const idle = document.getElementById('frontIdle');
      const preview = document.getElementById('frontPreview');
      const changeBtn = document.getElementById('formImgChange');
      const area = document.getElementById('frontUploadArea');
      const errEl = document.getElementById('formImgError');
      if (idle) idle.style.display = 'block';
      if (preview) { preview.innerHTML = ''; preview.classList.remove('show'); }
      if (changeBtn) changeBtn.style.display = 'none';
      if (area) area.classList.remove('has-image');
      if (errEl) errEl.style.display = 'none';
    }

    function setupFormFrontUpload() {
      const area = document.getElementById('frontUploadArea');
      const input = document.getElementById('frontInput');
      if (!area || !input) return;
      area.addEventListener('click', (e) => {
        if (e.target.closest('.btn-change')) return;
        input.click();
      });
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
      });
      input.addEventListener('change', () => {
        if (input.files && input.files[0]) handleFormFrontImage(input.files[0]);
      });
      ['dragenter', 'dragover'].forEach(ev => {
        area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.add('dragover'); });
      });
      ['dragleave', 'drop'].forEach(ev => {
        area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.remove('dragover'); });
      });
      area.addEventListener('drop', (e) => {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handleFormFrontImage(f);
      });
    }

    function setupFormBackUpload() {
      const area = document.getElementById('backUploadArea');
      const input = document.getElementById('backInput');
      if (!area || !input) return;
      area.addEventListener('click', () => input.click());
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
      });
      input.addEventListener('change', () => {
        if (input.files && input.files[0]) handleFormBackImage(input.files[0]);
      });
      ['dragenter', 'dragover'].forEach(ev => {
        area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.add('dragover'); });
      });
      ['dragleave', 'drop'].forEach(ev => {
        area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.remove('dragover'); });
      });
      area.addEventListener('drop', (e) => {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handleFormBackImage(f);
      });
    }

    // ================================================================
    // EXTRA GALLERY PHOTOS (product form)
    // ================================================================
    const MAX_EXTRA_IMAGES = 4;

    function renderExtraPreviews() {
      const wrap = document.getElementById('extraPreviews');
      const idle = document.getElementById('extraIdle');
      if (!wrap) return;
      wrap.innerHTML = '';
      extraImageItems.forEach((item, index) => {
        const thumb = document.createElement('div');
        thumb.className = 'extra-thumb';
        const img = document.createElement('img');
        img.src = item.url;
        img.alt = 'Extra photo ' + (index + 1);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', 'Remove extra photo ' + (index + 1));
        remove.addEventListener('click', (e) => { e.stopPropagation(); removeExtraPhoto(index); });
        thumb.appendChild(img);
        thumb.appendChild(remove);
        wrap.appendChild(thumb);
      });
      if (idle) idle.style.display = extraImageItems.length >= MAX_EXTRA_IMAGES ? 'none' : 'block';
    }

    function removeExtraPhoto(index) {
      const item = extraImageItems[index];
      if (!item) return;
      // Only fresh uploads hold a blob: URL; remote URLs are just dereferenced.
      if (item.blob && typeof item.url === 'string' && item.url.startsWith('blob:')) URL.revokeObjectURL(item.url);
      extraImageItems.splice(index, 1);
      renderExtraPreviews();
    }

    // Compress every picked/dropped file to WebP (same pipeline as front/back)
    // and add as many as the remaining capacity allows.
    async function handleFormExtraFiles(fileList) {
      const errEl = document.getElementById('extraImgError');
      errEl.style.display = 'none';
      const files = Array.from(fileList || []).filter(Boolean);
      const input = document.getElementById('extraInput');
      if (input) input.value = ''; // allow re-picking the same files later
      if (!files.length) return;
      if (extraImageItems.length >= MAX_EXTRA_IMAGES) {
        errEl.textContent = `A product can have at most ${MAX_EXTRA_IMAGES} extra photos. Remove one to add another.`;
        errEl.style.display = 'block';
        return;
      }
      let accepted = 0, skippedType = 0, skippedFull = 0, failed = 0;
      for (const file of files) {
        if (!file.type || !file.type.startsWith('image/')) { skippedType++; continue; }
        if (extraImageItems.length >= MAX_EXTRA_IMAGES) { skippedFull++; continue; }
        try {
          const optimized = await compressToWebP(file);
          extraImageItems.push({ url: URL.createObjectURL(optimized.blob), blob: optimized.blob });
          accepted++;
        } catch (err) { failed++; }
      }
      renderExtraPreviews();
      const problems = [];
      if (skippedType) problems.push(`${skippedType} file${skippedType > 1 ? 's were' : ' was'} not an image`);
      if (skippedFull) problems.push(`${skippedFull} skipped — max ${MAX_EXTRA_IMAGES} extra photos`);
      if (failed) problems.push(`${failed} could not be processed`);
      if (problems.length) {
        errEl.textContent = 'Some photos were not added: ' + problems.join(' · ') + '.';
        errEl.style.display = 'block';
      } else if (!accepted) {
        errEl.textContent = 'That file type is not supported. Please choose photos (JPEG, PNG or WebP).';
        errEl.style.display = 'block';
      }
    }

    function clearFormExtras() {
      extraImageItems.forEach(item => {
        if (item.blob && typeof item.url === 'string' && item.url.startsWith('blob:')) URL.revokeObjectURL(item.url);
      });
      extraImageItems = [];
      originalExtraUrls = [];
      const errEl = document.getElementById('extraImgError');
      if (errEl) errEl.style.display = 'none';
      renderExtraPreviews();
    }

    function setupFormExtraUpload() {
      const area = document.getElementById('extraUploadArea');
      const input = document.getElementById('extraInput');
      if (!area || !input) return;
      area.addEventListener('click', (e) => {
        if (e.target.closest('.extra-thumb')) return; // remove buttons handle themselves
        input.click();
      });
      area.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
      });
      input.addEventListener('change', () => handleFormExtraFiles(input.files));
      ['dragenter', 'dragover'].forEach(ev => {
        area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.add('dragover'); });
      });
      ['dragleave', 'drop'].forEach(ev => {
        area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.remove('dragover'); });
      });
      area.addEventListener('drop', (e) => {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) handleFormExtraFiles(e.dataTransfer.files);
      });
    }

    // ================================================================
    // SAVE PRODUCT (Create / Update)
    // ================================================================
    async function handleSaveProduct(e) {
      e.preventDefault();
      const editId = document.getElementById('editId').value;
      const successEl = document.getElementById('formSuccess');
      const errorEl = document.getElementById('formError');
      const btn = document.getElementById('saveBtn');

      successEl.style.display = 'none';
      errorEl.style.display = 'none';

      if (btn.disabled) return; // Enter inside a text field can re-submit while a save is in flight
      if (optionUploadInFlight > 0) {
        errorEl.textContent = 'Please wait a moment for option image uploads to finish.';
        errorEl.style.display = 'block';
        return;
      }

      const name = document.getElementById('prodName').value.trim();
      const price = document.getElementById('prodPrice').value;

      if (!name || !price || isNaN(parseFloat(price)) || parseFloat(price) <= 0) {
        errorEl.textContent = 'Please fill in the product name and a valid price.';
        errorEl.style.display = 'block';
        return;
      }
      if (!editId && !formImageBlob) {
        errorEl.textContent = 'Please add a picture of the product.';
        errorEl.style.display = 'block';
        return;
      }
      const salePriceCheck = document.getElementById('prodSalePrice').value;
      if (salePriceCheck !== '' && (isNaN(parseFloat(salePriceCheck)) || parseFloat(salePriceCheck) <= 0 || parseFloat(salePriceCheck) >= parseFloat(price))) {
        errorEl.textContent = 'Sale price must be lower than the regular price.';
        errorEl.style.display = 'block';
        return;
      }

      const formData = new FormData();
      formData.append('name', name);
      const _catVal = (document.getElementById('prodCategory').value || '').trim();
      if (!_catVal) { errorEl.textContent = 'Please select a category.'; errorEl.style.display = 'block'; return; }
      formData.append('category', _catVal);
      formData.append('fit', document.getElementById('prodFit').value.trim() || 'Regular');
      formData.append('price', price);

      const salePrice = document.getElementById('prodSalePrice').value;
      // An empty field on edit means remove the discount, not retain the old price.
      if (editId || salePrice) formData.append('sale_price', salePrice);

      const unitCost = document.getElementById('prodUnitCost').value;
      if (unitCost) formData.append('unit_cost', unitCost);

      formData.append('description', document.getElementById('prodDesc').value.replace(/\r\n?/g, '\n'));
      // Detail-tab copy is always sent so clearing the field really clears it
      // (an omitted key means "keep what is stored" on edit).
      formData.append('fabric_care', document.getElementById('prodFabricCare').value.replace(/\r\n?/g, '\n'));
      formData.append('fit_guide', document.getElementById('prodFitGuide').value.replace(/\r\n?/g, '\n'));

      const sizesOffered = selectedSizes();
      if (!sizesOffered.length) {
        errorEl.textContent = 'Pick at least one size.';
        errorEl.style.display = 'block';
        return;
      }
      formData.append('sizes', JSON.stringify(sizesOffered));

      // Validate & append optional Colors, Designs, and Custom Size
      const colorsEnabled = document.getElementById('prodColorsEnabled').checked;
      const colorsRequired = colorsEnabled && document.getElementById('prodColorsRequired').checked;
      const colorStockEnabled = colorsEnabled && document.getElementById('prodColorStockEnabled').checked;
      const designsEnabled = document.getElementById('prodDesignsEnabled').checked;
      const designsRequired = designsEnabled && document.getElementById('prodDesignsRequired').checked;
      const customSizeEnabled = document.getElementById('prodCustomSizeEnabled').checked;
      const customStockRaw = document.getElementById('prodCustomSizeStock').value.trim();

      if (colorsEnabled && !formColorsState.length) {
        errorEl.textContent = 'Add at least one color, or uncheck "Show Colors on Storefront".';
        errorEl.style.display = 'block';
        return;
      }
      const colorNamesSeen = new Set();
      for (let i = 0; i < formColorsState.length; i++) {
        const c = formColorsState[i];
        const nm = String(c.name || '').trim();
        if (!nm) {
          errorEl.textContent = `Enter a name for Color #${i + 1}.`;
          errorEl.style.display = 'block';
          return;
        }
        if (colorNamesSeen.has(nm.toLowerCase())) {
          errorEl.textContent = `Duplicate color name "${nm}". Each color needs a unique name.`;
          errorEl.style.display = 'block';
          return;
        }
        colorNamesSeen.add(nm.toLowerCase());
        if (!/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(c.hex || '').trim())) {
          errorEl.textContent = `Color "${nm}" needs a valid hex code (e.g. #1A1815).`;
          errorEl.style.display = 'block';
          return;
        }
      }

      if (designsEnabled && !formDesignsState.length) {
        errorEl.textContent = 'Add at least one design, or uncheck "Show Designs on Storefront".';
        errorEl.style.display = 'block';
        return;
      }
      const designNamesSeen = new Set();
      for (let i = 0; i < formDesignsState.length; i++) {
        const d = formDesignsState[i];
        const nm = String(d.name || '').trim();
        if (!nm) {
          errorEl.textContent = `Enter a name for Design #${i + 1}.`;
          errorEl.style.display = 'block';
          return;
        }
        if (designNamesSeen.has(nm.toLowerCase())) {
          errorEl.textContent = `Duplicate design name "${nm}". Each design needs a unique name.`;
          errorEl.style.display = 'block';
          return;
        }
        designNamesSeen.add(nm.toLowerCase());
      }

      if (customStockRaw !== '' && !/^\d+$/.test(customStockRaw)) {
        errorEl.textContent = 'Custom-size slot limit must be a non-negative whole number, or left empty.';
        errorEl.style.display = 'block';
        return;
      }
      const fieldLabelsSeen = new Set();
      for (let i = 0; i < formCustomFieldsState.length; i++) {
        const f = formCustomFieldsState[i];
        const lbl = String(f.label || '').trim();
        if (!lbl) {
          errorEl.textContent = `Enter a label for Measurement Field #${i + 1} (e.g. Chest, Length).`;
          errorEl.style.display = 'block';
          return;
        }
        if (fieldLabelsSeen.has(lbl.toLowerCase())) {
          errorEl.textContent = `Duplicate measurement field "${lbl}".`;
          errorEl.style.display = 'block';
          return;
        }
        fieldLabelsSeen.add(lbl.toLowerCase());
        const minV = f.min !== '' ? Number(f.min) : null;
        const maxV = f.max !== '' ? Number(f.max) : null;
        if (minV !== null && (!Number.isFinite(minV) || minV < 0 || minV > 1000)) {
          errorEl.textContent = `Minimum for "${lbl}" must be between 0 and 1000.`;
          errorEl.style.display = 'block';
          return;
        }
        if (maxV !== null && (!Number.isFinite(maxV) || maxV <= 0 || maxV > 1000)) {
          errorEl.textContent = `Maximum for "${lbl}" must be between 0.1 and 1000.`;
          errorEl.style.display = 'block';
          return;
        }
        if (minV !== null && maxV !== null && minV > maxV) {
          errorEl.textContent = `Minimum for "${lbl}" cannot exceed its maximum.`;
          errorEl.style.display = 'block';
          return;
        }
      }

      formData.append('colors', JSON.stringify(formColorsState));
      formData.append('colors_enabled', colorsEnabled ? 'true' : 'false');
      formData.append('colors_required', colorsRequired ? 'true' : 'false');
      formData.append('color_stock_enabled', colorStockEnabled ? 'true' : 'false');
      formData.append('designs', JSON.stringify(formDesignsState));
      formData.append('designs_enabled', designsEnabled ? 'true' : 'false');
      formData.append('designs_required', designsRequired ? 'true' : 'false');
      formData.append('custom_size_enabled', customSizeEnabled ? 'true' : 'false');
      formData.append('custom_size_stock_qty', customStockRaw);
      formData.append('custom_size_fields', JSON.stringify(formCustomFieldsState));
      if (Object.keys(formOptionImageVariants).length) {
        formData.append('option_image_variants', JSON.stringify(formOptionImageVariants));
      }

      if (colorStockEnabled) {
        snapshotColorStockInputs();
        const matrix = {};
        for (const c of formColorsState) {
          matrix[c.id] = {};
          const bySz = formColorSizeStockState[c.id] || {};
          for (const sz of sizesOffered) {
            const rawQ = bySz[sz] !== undefined && bySz[sz] !== '' ? bySz[sz] : '0';
            const q = parseSizeQty(rawQ);
            if (q === null) {
              errorEl.textContent = `Stock for ${c.name} (${sz}) must be a non-negative whole number.`;
              errorEl.style.display = 'block';
              return;
            }
            matrix[c.id][sz] = q;
          }
        }
        formData.append('color_size_stock', JSON.stringify(matrix));
      } else {
        // Stock per size: all or nothing. Empty boxes mean "not tracked" (create)
        // or "keep the current count" (edit).
        const typed = readSizeStockInputs();
        const filledSizes = sizesOffered.filter(sz => typed[sz] !== undefined && typed[sz] !== '');
        if (filledSizes.length) {
          const counts = {};
          for (const sz of sizesOffered) {
            const q = parseSizeQty(typed[sz] || '');
            if (q === null) {
              errorEl.textContent = typed[sz] ? `Stock for size ${sz} must be a whole number.` : `Enter a stock quantity for size ${sz}, or leave every size empty.`;
              errorEl.style.display = 'block';
              return;
            }
            counts[sz] = q;
          }
          formData.append('size_stock', JSON.stringify(counts));
        }
      }

      // Picture (compressed to WebP client-side) and back image. Every blob
      // MUST be appended with an explicit filename: a nameless Blob is sent as
      // filename="blob", which the server's image-only upload filter rejects
      // (back-image saves used to fail with "Only image files are allowed").
      if (formImageBlob) formData.append('front_image', formImageBlob, 'pic-' + Date.now() + '.webp');
      if (currentImageFiles.back) formData.append('back_image', currentImageFiles.back, 'back-' + Date.now() + '.webp');

      // Extra gallery photos: new uploads, plus (on edit) the removal list for
      // any existing photo the admin deleted from the form.
      const newExtras = extraImageItems.filter(item => item.blob);
      const stamp = Date.now();
      newExtras.forEach((item, index) => formData.append('extra_images', item.blob, `extra-${stamp}-${index}.webp`));
      if (editId) {
        const keptUrls = extraImageItems.filter(item => !item.blob && item.url).map(item => item.url);
        const removedUrls = originalExtraUrls.filter(url => !keptUrls.includes(url));
        if (removedUrls.length) formData.append('remove_extra', JSON.stringify(removedUrls));
      }

      btnLoading(btn, true, editId ? 'Updating…' : 'Adding…');

      try {
        let res;
        if (editId) {
          res = await fetch('/api/products/' + editId, { method: 'PUT', body: formData });
        } else {
          res = await fetch('/api/products', { method: 'POST', body: formData });
        }

        if (res.ok) {
          const product = await res.json();
          if (editId) {
            successEl.textContent = 'Product updated successfully!';
          } else {
            successEl.textContent = 'Product added — it\'s live in the shop.';
          }
          // resetForm() clears the live card, so show it afterwards for creates
          resetForm();
          if (!editId) {
            document.getElementById('formLcImg').src = product.front_image || '';
            document.getElementById('formLcName').textContent = product.name;
            document.getElementById('formLcPrice').textContent = fmtRs(product.sale_price || product.price);
            document.getElementById('formLiveCard').classList.add('show');
          }
          successEl.style.display = 'block';
          await loadProducts();
          refreshStatsIfNeeded();
        } else {
          const data = await res.json().catch(() => ({}));
          if (res.status !== 401) { // a 401 already bounced us back to the login screen
            errorEl.textContent = data.error || 'Failed to save product.';
            errorEl.style.display = 'block';
          }
        }
      } catch (err) {
        errorEl.textContent = 'Connection error. Make sure the server is running.';
        errorEl.style.display = 'block';
      }

      btnLoading(btn, false);
    }

    // ================================================================
    // QUICK UPLOAD (image + price)
    // ================================================================
    let quickImageBlob = null;
    let quickImageName = '';
    let quickUploading = false;

    function setupQuickUpload() {
      const zone = document.getElementById('uploadZone');
      const input = document.getElementById('quickImage');

      // Tap / click to open file picker
      zone.addEventListener('click', (e) => {
        if (e.target.closest('.preview-box')) return; // don't reopen picker from preview UI
        input.click();
      });
      zone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
      });
      input.addEventListener('change', () => {
        if (input.files && input.files[0]) handleQuickFile(input.files[0]);
      });

      // Drag & drop (desktop)
      ['dragenter', 'dragover'].forEach(ev => {
        zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('dragover'); });
      });
      ['dragleave', 'drop'].forEach(ev => {
        zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('dragover'); });
      });
      zone.addEventListener('drop', (e) => {
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handleQuickFile(f);
      });
    }

    async function handleQuickFile(file) {
      const uzError = document.getElementById('uzError');
      uzError.style.display = 'none';

      if (!file.type.startsWith('image/')) {
        uzError.textContent = 'That file type is not supported. Please choose a photo (JPEG, PNG or WebP).';
        uzError.style.display = 'block';
        return;
      }

      quickImageName = file.name;

      // Immediate preview of the raw selection
      const rawUrl = URL.createObjectURL(file);
      document.getElementById('previewImg').src = rawUrl;
      document.getElementById('uzIdle').style.display = 'none';
      document.getElementById('previewBox').classList.add('show');
      document.getElementById('previewMeta').textContent = 'Optimizing…';

      try {
        const optimized = await compressToWebP(file);
        quickImageBlob = optimized.blob;
        URL.revokeObjectURL(rawUrl);
        document.getElementById('previewImg').src = URL.createObjectURL(optimized.blob);
        const kb = Math.max(1, Math.round(optimized.blob.size / 1024));
        const type = optimized.blob.type.includes('webp') ? 'WebP' : 'JPEG';
        document.getElementById('previewMeta').textContent =
          `Optimized · ${optimized.width}px · ${type} · ${kb} KB`;
        document.getElementById('uploadZone').classList.add('has-image');
      } catch (err) {
        quickImageBlob = null;
        URL.revokeObjectURL(rawUrl);
        document.getElementById('uzIdle').style.display = 'block';
        document.getElementById('previewBox').classList.remove('show');
        document.getElementById('uploadZone').classList.remove('has-image');
        uzError.textContent = 'Could not process that image. Please try a different photo.';
        uzError.style.display = 'block';
      }
    }

    // Resize to a max width and re-encode as WebP (canvas-based, no server deps)
    async function compressToWebP(file, maxWidth = 1200, quality = 0.82) {
      const img = await loadImageEl(file);
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('image has no dimensions');
      const scale = Math.min(1, maxWidth / img.naturalWidth);
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      let blob = await canvasToBlob(canvas, 'image/webp', quality);
      if (!blob || !blob.type.includes('webp')) {
        const jpg = await canvasToBlob(canvas, 'image/jpeg', 0.9);
        if (jpg) return { blob: jpg, width: w };
        throw new Error('encoding failed');
      }
      return { blob, width: w };
    }

    function loadImageEl(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
        img.src = url;
      });
    }

    function canvasToBlob(canvas, type, quality) {
      return new Promise((resolve) => {
        canvas.toBlob((b) => resolve(b), type, quality);
      });
    }

    function clearImageSelection() {
      quickImageBlob = null;
      quickImageName = '';
      const img = document.getElementById('previewImg');
      if (img && img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      document.getElementById('quickImage').value = '';
      document.getElementById('uzIdle').style.display = 'block';
      document.getElementById('previewBox').classList.remove('show');
      document.getElementById('uploadZone').classList.remove('has-image');
      document.getElementById('uzError').style.display = 'none';
    }

    function productNameFromFile(filename) {
      let base = (filename || '').replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
      if (!base) base = 'New Drop';
      return base.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ').slice(0, 60) || 'New Drop';
    }

    async function handleQuickUpload() {
      if (quickUploading) return;
      const priceInput = document.getElementById('quickPrice');
      const price = parseFloat(priceInput.value);
      const successEl = document.getElementById('quickSuccess');
      const errorEl = document.getElementById('quickError');

      successEl.style.display = 'none';
      errorEl.style.display = 'none';

      if (!quickImageBlob) {
        errorEl.textContent = 'Please choose an image first.';
        errorEl.style.display = 'block';
        return;
      }
      if (!price || isNaN(price) || price <= 0) {
        errorEl.textContent = 'Please enter a valid price.';
        errorEl.style.display = 'block';
        return;
      }
      const stockInput = document.getElementById('quickStockQty');
      const stockValue = stockInput ? stockInput.value.trim() : '';
      if (stockValue !== '' && (!Number.isSafeInteger(Number(stockValue)) || Number(stockValue) < 0)) {
        errorEl.textContent = 'Stock quantity must be a whole number of zero or more.';
        errorEl.style.display = 'block';
        return;
      }

      const formData = new FormData();
      formData.append('name', productNameFromFile(quickImageName));
      const quickCat = document.getElementById('quickCategory');
      const quickSz = document.getElementById('quickSize');
      const _qCat = (quickCat && quickCat.value || '').trim();
      if (!_qCat) { errorEl.textContent = 'Please select a category.'; errorEl.style.display = 'block'; return; }
      formData.append('category', _qCat);
      formData.append('fit', 'Regular');
      formData.append('price', String(price));
      formData.append('sizes', JSON.stringify([(quickSz && quickSz.value) || 'L']));
      if (stockValue !== '') formData.append('stock_qty', String(Number(stockValue)));
      formData.append('front_image', quickImageBlob, 'drop-' + Date.now() + '.webp');

      quickUploading = true;
      const btn = document.getElementById('quickUploadBtn');
      btn.disabled = true;
      btn.classList.add('spinning');
      btn.innerHTML = '<span class="spinner"></span> Uploading…';

      try {
        const res = await fetch('/api/products', { method: 'POST', body: formData });
        if (res.ok) {
          const product = await res.json();
          successEl.textContent = 'Product added — it\'s now live in the shop.';
          successEl.style.display = 'block';
          document.getElementById('lcImg').src = product.front_image;
          document.getElementById('lcName').textContent = product.name;
          document.getElementById('lcPrice').textContent = 'Rs. ' + (product.sale_price || product.price);
          document.getElementById('liveCard').classList.add('show');
          clearImageSelection();
          priceInput.value = '';
          if (stockInput) stockInput.value = '';
          await loadProducts(); // keep the Products tab in sync
          refreshStatsIfNeeded();
        } else {
          let msg = 'Upload failed. Please try again.';
          try { const d = await res.json(); if (d.error) msg = d.error; } catch (e) {}
          errorEl.textContent = msg;
          errorEl.style.display = 'block';
        }
      } catch (err) {
        errorEl.textContent = 'Connection error. Check your connection and try again.';
        errorEl.style.display = 'block';
      } finally {
        quickUploading = false;
        btn.disabled = false;
        btn.classList.remove('spinning');
        btn.textContent = 'Upload';
      }
    }

    // ================================================================
    // ORDERS
    // ================================================================
    // ================================================================
    // ORDERS — paginated list, optimistic row updates, undo
    // ================================================================
    const ORDER_STATUS_LABELS = { pending:'Pending', awaiting_verification:'Awaiting Payment', confirmed:'Confirmed', shipped:'Shipped', delivered:'Delivered', cancelled:'Cancelled' };
    const ORDER_STATUS_VERB = { confirmed:'Confirm', shipped:'Ship', delivered:'Mark delivered' };
    const NEXT_ORDER_STATUS = { pending:'confirmed', awaiting_verification:'confirmed', confirmed:'shipped', shipped:'delivered' };
    const FORWARD_STATUSES = ['confirmed', 'shipped', 'delivered'];

    function showAdminToast(message, type, action, duration) {
      const stack = document.getElementById('adminToasts');
      if (!stack) return null;
      const token = 'toast-' + (++toastSeq);
      const el = document.createElement('div');
      el.className = 'admin-toast';
      el.dataset.type = type || 'success';
      el.setAttribute('role', el.dataset.type === 'error' ? 'alert' : 'status');
      const text = document.createElement('span');
      text.className = 'toast-message';
      text.textContent = message;
      el.appendChild(text);
      if (action && action.label) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.action = 'toast-action';
        btn.dataset.token = token;
        btn.textContent = action.label;
        el.appendChild(btn);
      }
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'dismiss';
      close.dataset.action = 'dismiss-toast';
      close.dataset.token = token;
      close.setAttribute('aria-label', 'Dismiss notification');
      close.textContent = '×';
      el.appendChild(close);
      stack.appendChild(el);
      const timer = setTimeout(() => dismissAdminToast(token), duration == null ? 6000 : duration);
      adminToasts.set(token, { el, timer, action: action && action.fn });
      return token;
    }
    function dismissAdminToast(token) {
      const entry = adminToasts.get(token);
      if (!entry) return;
      clearTimeout(entry.timer);
      if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
      adminToasts.delete(token);
    }
    function runToastAction(token) {
      const entry = adminToasts.get(token);
      if (!entry) return;
      dismissAdminToast(token);
      if (typeof entry.action === 'function') entry.action();
    }

    function findOrder(id) { return allOrders.find(o => String(o.id) === String(id)); }
    function orderRow(id) { return document.querySelector('#ordersList .order-row[data-order-id="' + String(id).replace(/["\\]/g, '') + '"]'); }
    function relativeOrderTime(value) {
      if (!value) return '';
      const date = new Date(String(value).replace(' ', 'T'));
      if (isNaN(date.getTime())) return String(value).slice(0, 16);
      const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
      if (seconds < 60) return 'just now';
      if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
      if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
      if (seconds < 604800) return Math.floor(seconds / 86400) + 'd ago';
      return date.toLocaleDateString();
    }
    function customerInitials(name) {
      return String(name || '?').trim().split(/\s+/).slice(0, 2).map(p => p.charAt(0).toUpperCase()).join('') || '?';
    }

    function applyOrderStatus(id, status) {
      const order = findOrder(id);
      const previous = order && order.status;
      if (order) order.status = status;
      if (previous && previous !== status && Object.prototype.hasOwnProperty.call(orderStatusCounts, previous)) {
        orderStatusCounts[previous] = Math.max(0, (Number(orderStatusCounts[previous]) || 0) - 1);
        orderStatusCounts[status] = (Number(orderStatusCounts[status]) || 0) + 1;
        updateOrderTabs();
      }
      const row = orderRow(id);
      if (!row) return;
      row.dataset.status = status;
      const badge = row.querySelector('.status-badge');
      if (badge) {
        badge.className = 'status-badge status-' + status;
        const label = badge.querySelector('.status-label');
        if (label) label.textContent = ORDER_STATUS_LABELS[status] || status;
        else badge.textContent = ORDER_STATUS_LABELS[status] || status;
        badge.setAttribute('aria-label', 'Status: ' + (ORDER_STATUS_LABELS[status] || status));
      }
      const next = NEXT_ORDER_STATUS[status];
      const btn = row.querySelector('.next-step-btn');
      if (btn) {
        btn.hidden = !next;
        if (next) {
          btn.dataset.status = next;
          btn.textContent = ORDER_STATUS_VERB[next] || next;
          btn.setAttribute('aria-label', (ORDER_STATUS_VERB[next] || next) + ' order ' + (order ? order.order_number : id));
        }
      }
    }
    function patchOrderPayment(id, field, value, text) {
      const order = findOrder(id);
      if (order) order[field] = value ? 1 : 0;
      const row = orderRow(id);
      if (!row) return;
      const chip = row.querySelector('[data-payment-field="' + field + '"]');
      if (chip) chip.textContent = text;
    }
    function markOrderPending(id, on) {
      const row = orderRow(id);
      if (!row) return;
      if (on) row.dataset.pending = 'true'; else row.removeAttribute('data-pending');
      row.setAttribute('aria-busy', on ? 'true' : 'false');
    }
    function scheduleOrderStatsRefresh() {
      if (orderStatsTimer) clearTimeout(orderStatsTimer);
      // Stats are derived from cancelled/delivered counts; refetch once, after
      // the row and its toast have already painted.
      orderStatsTimer = setTimeout(() => { orderStatsTimer = null; loadDashboardStats(); }, 400);
    }

    function updateOrderTabs() {
      const total = orderTotal || Object.values(orderStatusCounts || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
      document.querySelectorAll('.order-tab').forEach(btn => {
        const countEl = btn.querySelector('.order-tab-count');
        if (countEl) countEl.textContent = btn.dataset.status ? (Number(orderStatusCounts[btn.dataset.status]) || 0) : total;
        btn.setAttribute('aria-pressed', btn.classList.contains('active') ? 'true' : 'false');
      });
    }
    function setOrderTab(status) {
      const select = document.getElementById('orderStatusFilter');
      if (select) select.value = status || '';
      document.querySelectorAll('.order-tab').forEach(btn => btn.classList.toggle('active', (btn.dataset.status || '') === (status || '')));
      updateOrderTabs();
      loadOrders();
    }

    async function loadOrders(options) {
      const opts = options || {};
      const listEl = document.getElementById('ordersList');
      if (orderLoading) return;
      orderLoading = true;
      if (!opts.append && !allOrders.length) setListLoading(listEl, skeletonRows(5, { thumb: false }));
      const search = (document.getElementById('orderSearch') || {}).value || '';
      const status = (document.getElementById('orderStatusFilter') || {}).value || '';
      const offset = opts.append ? orderOffset : 0;
      const query = new URLSearchParams({ limit: String(orderPageSize), offset: String(offset) });
      if (status) query.set('status', status);
      if (search.trim()) query.set('search', search.trim());
      try {
        const res = await fetch('/api/orders?' + query.toString());
        if (!res.ok) throw new Error('Orders request failed');
        const data = await res.json();
        const page = Array.isArray(data) ? data : (data.orders || []);
        if (opts.append) {
          const known = new Set(allOrders.map(o => String(o.id)));
          allOrders = allOrders.concat(page.filter(o => !known.has(String(o.id))));
        } else {
          allOrders = page;
        }
        orderTotal = Array.isArray(data) ? page.length : (Number(data.total) || page.length);
        orderOffset = offset + page.length;
        orderHasMore = allOrders.length < orderTotal;
        filterOrders();
        // The delete-cancelled control follows the live count of this list.
        refreshCancelledCount();
      } catch (err) {
        if (!opts.append) {
          allOrders = [];
          orderTotal = 0;
          orderHasMore = false;
          listEl.innerHTML = '<div class="empty-state">Failed to load orders. <button type="button" data-action="load-orders">Retry</button></div>';
        } else {
          showAdminToast('Could not load more orders. Please retry.', 'error');
        }
      } finally {
        orderLoading = false;
        clearListBusy(listEl);
        const more = document.getElementById('loadMoreOrders');
        if (more) more.hidden = !orderHasMore || orderLoading;
        const statusEl = document.getElementById('orderPageStatus');
        if (statusEl) statusEl.textContent = orderTotal ? 'Showing ' + allOrders.length + ' of ' + orderTotal + ' orders' : '';
        updateOrderTabs();
      }
    }

    function filterOrders() {
      const status = document.getElementById('orderStatusFilter').value;
      const q = (document.getElementById('orderSearch') ? document.getElementById('orderSearch').value : '').toLowerCase().trim();
      let filtered = [...allOrders];
      if (status) filtered = filtered.filter(o => (o.status || 'pending').toLowerCase() === status);
      if (q) filtered = filtered.filter(o =>
        String(o.order_number || '').toLowerCase().includes(q) ||
        String(o.customer_name || '').toLowerCase().includes(q) ||
        String(o.phone || '').toLowerCase().includes(q) ||
        String(o.email || '').toLowerCase().includes(q));
      filtered.sort((a, b) => { const da = new Date(a.created_at || 0).getTime(); const db = new Date(b.created_at || 0).getTime(); return orderSortAsc ? da - db : db - da; });
      renderOrderList(filtered);
      updateOrderTabs();
      return filtered;
    }
    function onOrderSearchInput() {
      if (orderSearchTimer) clearTimeout(orderSearchTimer);
      orderSearchTimer = setTimeout(() => {
        // With one page in memory the filter is instant and local; once there
        // are more pages the server is the only place the full set lives.
        if (orderHasMore || orderTotal > orderPageSize) loadOrders();
        else filterOrders();
      }, 250);
    }
    function toggleOrderSort() {
      orderSortAsc = !orderSortAsc;
      document.getElementById('orderSortLabel').innerHTML = (orderSortAsc ? icon('arrow-up') + ' Oldest' : icon('arrow-down') + ' Newest');
      filterOrders();
    }
    function exportOrdersCsv() {
      const st = document.getElementById('orderStatusFilter').value;
      const q = (document.getElementById('orderSearch') || {}).value || '';
      const params = new URLSearchParams();
      if (st) params.set('status', st);
      if (q.trim()) params.set('search', q.trim());
      window.location.href = '/api/orders/export/csv' + (params.toString() ? '?' + params.toString() : '');
    }
    function renderOrderList(orders) {
      const list = document.getElementById('ordersList');
      if (!orders.length) {
        list.innerHTML = '<div class="empty-state"><span class="empty-icon" aria-hidden="true">' + icon('cart') + '</span><p>' + (allOrders.length ? 'No orders match this status.' : 'No orders yet. Orders placed on the storefront will appear here.') + '</p>'
          + '<button type="button" class="btn-secondary empty-action" data-action="load-orders">Refresh orders</button></div>';
        return;
      }
      let html = `
        <div class="product-row header-row">
          <span>Order</span><span>Customer</span><span>Items</span><span>Total</span><span>Payment</span><span>Status</span>
        </div>
      `;
      orders.forEach(o => {
        const items = o.items || [];
        const count = items.reduce((s, i) => s + (i.qty || 1), 0);
        const date = (o.created_at || '').replace('T', ' ').slice(0, 16);
        const pay = o.payment_method === 'bank' ? 'Bank Transfer' : o.payment_method === 'jazzcash' ? 'JazzCash' : 'COD';
        const st = (o.status || 'pending').toLowerCase();
        const statusLabel = ORDER_STATUS_LABELS[st] || st;
        const next = NEXT_ORDER_STATUS[st];
        const nextBtn = next
          ? `<button type="button" class="next-step-btn" data-action="advance-order" data-id="${o.id}" data-status="${next}">${ORDER_STATUS_VERB[next] || next}</button>`
          : '';
        const payRef = o.payment_ref ? `<div class="p-category pay-ref">Ref: ${esc(o.payment_ref)}</div>` : '';
        const codBadge = o.payment_method === 'cod' && o.cod_confirmed ? `<div class="p-category pay-badge pay-badge-success" data-payment-field="cod_confirmed">${icon('check')} COD Confirmed</div>` : `<div class="p-category pay-badge" data-payment-field="cod_confirmed" hidden></div>`;
        const expectedFee = Number(o.delivery_fee_expected);
        const shippingPendingBadge = o.shipping_pending && o.status !== 'cancelled'
          ? `<div class="p-category pay-badge pay-badge-accent">Delivery pending${Number.isFinite(expectedFee) && expectedFee > 0 ? ` · expected Rs. ${expectedFee}` : ''}</div>`
          : '';
        const verifiedBadge = o.payment_method !== 'cod'
          ? `<div class="p-category pay-badge ${o.payment_verified ? 'pay-badge-success' : ''}" data-payment-field="payment_verified">${o.payment_verified ? icon('check') + ' Payment Verified' : 'Payment unverified'}</div>` : '';
        const payOpts = o.payment_method !== 'cod'
          ? `<button data-action="verify-payment" data-id="${o.id}" data-value="${o.payment_verified ? 'false' : 'true'}" class="status-opt status-opt-confirmed">${icon('credit-card')} ${o.payment_verified ? 'Remove Verification' : 'Verify Payment'}</button>`
          : `<button data-action="cod-confirm" data-id="${o.id}" data-value="${o.cod_confirmed ? 'false' : 'true'}" class="status-opt status-opt-delivered">${icon('dollar')} ${o.cod_confirmed ? 'Undo COD Confirmation' : 'Mark COD Confirmed'}</button>`;
        html += `
          <div class="product-row order-row" data-order-id="${o.id}" data-status="${esc(st)}" data-pending="false" data-keys="order-row" tabindex="0">
            <div data-label="Order">
              <button type="button" class="p-name order-number-btn" data-action="open-order" data-id="${o.id}">${esc(o.order_number)}</button>
              <div class="p-category"><time datetime="${esc(o.created_at)}" title="${esc(date)}">${esc(relativeOrderTime(o.created_at))}</time></div>
            </div>
            <div data-label="Customer">
              <div class="order-customer"><span class="customer-avatar" aria-hidden="true">${esc(customerInitials(o.customer_name))}</span><span class="p-name">${esc(o.customer_name)}</span></div>
              <div class="p-category">${esc(o.phone)}</div>
            </div>
            <div class="p-category" data-label="Items">${count} item${count === 1 ? '' : 's'}</div>
            <div data-label="Total"><div class="p-price">${fmtRs(o.total)}</div>${shippingPendingBadge}</div>
            <div class="p-category" data-label="Payment"><span class="payment-chip">${pay}</span>${payRef}${codBadge}${verifiedBadge}</div>
            <div class="status-cell" data-label="Status">
              <span class="status-badge status-${esc(st)}" aria-label="Status: ${statusLabel}"><span class="status-dot" aria-hidden="true"></span><span class="status-label">${statusLabel}</span><span class="status-pending-spinner" aria-hidden="true"></span></span>
              ${nextBtn}
              <div class="status-dropdown">
                <button class="status-dropdown-btn" data-action="status-dropdown" aria-label="More status options for ${esc(o.order_number)}" aria-haspopup="true" aria-expanded="false" aria-controls="orderMenu-${o.id}">▾</button>
                <div class="status-dropdown-menu" id="orderMenu-${o.id}" role="menu">
                  ${payOpts}
                  <button data-action="order-status" data-id="${o.id}" data-status="awaiting_verification" class="status-opt">Awaiting Payment</button>
                  <button data-action="order-status" data-id="${o.id}" data-status="confirmed" class="status-opt status-opt-confirmed">${icon('check')} Confirm</button>
                  <button data-action="order-status" data-id="${o.id}" data-status="shipped" class="status-opt status-opt-shipped">${icon('truck')} Mark Shipped</button>
                  <button data-action="order-status" data-id="${o.id}" data-status="delivered" class="status-opt status-opt-delivered">${icon('check-circle')} Delivered</button>
                  <button data-action="order-status" data-id="${o.id}" data-status="cancelled" class="status-opt status-opt-cancelled">${icon('x')} Cancel</button>
                  <button data-action="order-status" data-id="${o.id}" data-status="pending" class="status-opt status-opt-pending">${icon('rotate')} Reset to Pending</button>
                </div>
              </div>
            </div>
          </div>
        `;
      });
      list.innerHTML = html;
    }

    function closeAllStatusDropdowns(returnFocus) {
      document.querySelectorAll('.status-dropdown-menu.open').forEach(m => {
        m.classList.remove('open');
        const btn = m.parentElement.querySelector('.status-dropdown-btn');
        if (btn && returnFocus) btn.setAttribute('aria-expanded', 'false');
      });
    }
    function toggleStatusDropdown(btn) {
      const menu = btn.nextElementSibling;
      const isOpen = menu.classList.contains('open');
      closeAllStatusDropdowns(true);
      if (!isOpen) {
        menu.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
      }
    }

    // Generic in-page confirmation (used by stock-moving order changes and
    // destructive catalogue/review actions). No browser confirm() anywhere.
    function askAdminConfirm(message, onAccept, acceptLabel) {
      const modal = document.getElementById('orderConfirmModal');
      const msg = document.getElementById('orderConfirmMessage');
      if (!modal || !msg) { onAccept(); return; }
      msg.textContent = message;
      const accept = modal.querySelector('[data-action="accept-order-confirm"]');
      if (accept) accept.textContent = acceptLabel || 'Confirm';
      orderConfirmRequest = { callback: onAccept };
      orderConfirmReturnFocus = document.activeElement;
      modal.hidden = false;
      const cancel = document.getElementById('orderConfirmCancel');
      if (cancel) cancel.focus();
    }
    function askOrderConfirmation(id, status, previous) {
      const order = findOrder(id);
      const number = order ? order.order_number : ('#' + id);
      const message = status === 'cancelled'
        ? `Cancel ${number}? This returns its units to inventory.`
        : `Move ${number} back to ${ORDER_STATUS_LABELS[status] || status} from Cancelled? Its units will be taken from stock again; the change is refused with no changes if stock is short.`;
      askAdminConfirm(message, () => performStatusPatch(id, status), 'Change status');
    }
    function closeOrderConfirm() {
      const modal = document.getElementById('orderConfirmModal');
      if (!modal || modal.hidden) return;
      modal.hidden = true;
      orderConfirmRequest = null;
      if (orderConfirmReturnFocus && typeof orderConfirmReturnFocus.focus === 'function') orderConfirmReturnFocus.focus();
      orderConfirmReturnFocus = null;
    }
    function acceptOrderConfirm() {
      const request = orderConfirmRequest;
      closeOrderConfirm();
      if (request && typeof request.callback === 'function') request.callback();
    }

    async function performStatusPatch(id, status, options) {
      const opts = options || {};
      if (inFlightOrders.has(id)) return;
      const order = findOrder(id);
      if (!order) return;
      const previous = order.status;
      if (previous === status) return;
      const affectsStats = (previous === 'cancelled') !== (status === 'cancelled') || status === 'delivered' || previous === 'delivered';
      inFlightOrders.add(id);
      closeAllStatusDropdowns(true);
      markOrderPending(id, true);
      applyOrderStatus(id, status); // optimistic: no list refetch, no scroll jump
      refreshOpenOrderDrawer();
      try {
        const res = await fetch('/api/orders/' + id + '/status', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, silent: opts.silent === true })
        });
        if (res.status === 401) { applyOrderStatus(id, previous); return; } // fetch wrapper shows login
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Failed to update status.');
        }
        const updated = await res.json();
        const current = findOrder(id);
        if (current) Object.assign(current, updated);
        applyOrderStatus(id, updated.status || status);
        markOrderPending(id, false);
        refreshOpenOrderDrawer();
        if (opts.undo) {
          showAdminToast('Status reverted to ' + (ORDER_STATUS_LABELS[updated.status || status] || status) + '. No email sent.', 'success');
        } else if (!opts.silent && FORWARD_STATUSES.includes(updated.status || status) && previous !== 'cancelled') {
          const number = (current && current.order_number) || order.order_number;
          showAdminToast('Order ' + number + ' marked ' + (ORDER_STATUS_LABELS[updated.status || status] || status) + '.', 'success', {
            label: 'Undo',
            fn: () => performStatusPatch(id, previous, { silent: true, undo: true })
          }, 6000);
        }
        if (affectsStats) scheduleOrderStatsRefresh();
        return updated;
      } catch (err) {
        applyOrderStatus(id, previous);
        markOrderPending(id, false);
        refreshOpenOrderDrawer();
        showAdminToast((err && err.message) || 'Connection error. The status was restored.', 'error');
      } finally {
        inFlightOrders.delete(id);
      }
    }

    function updateOrderStatus(id, status, options) {
      if (inFlightOrders.has(String(id)) || inFlightOrders.has(id)) return;
      const order = findOrder(id);
      const previous = order && order.status;
      const opts = options || {};
      const destructive = (status === 'cancelled' && previous !== 'cancelled') || (previous === 'cancelled' && status !== 'cancelled');
      if (destructive && !opts.undo) {
        askOrderConfirmation(id, status, previous);
        return;
      }
      return performStatusPatch(id, status, opts);
    }

    async function verifyPayment(id, verified) {
      if (inFlightOrders.has(id)) return;
      const order = findOrder(id);
      if (!order) return;
      const previous = !!order.payment_verified;
      inFlightOrders.add(id);
      closeAllStatusDropdowns(true);
      markOrderPending(id, true);
      patchOrderPayment(id, 'payment_verified', verified, verified ? icon('check') + ' Payment Verified' : 'Payment unverified');
      try {
        const res = await fetch('/api/orders/' + id + '/verify-payment', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verified })
        });
        if (res.status === 401) { patchOrderPayment(id, 'payment_verified', previous, previous ? icon('check') + ' Payment Verified' : 'Payment unverified'); return; }
        if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error || 'Failed to verify payment.'); }
        const updated = await res.json();
        Object.assign(order, updated);
        patchOrderPayment(id, 'payment_verified', !!updated.payment_verified, updated.payment_verified ? icon('check') + ' Payment Verified' : 'Payment unverified');
        showAdminToast('Payment verification updated.', 'success');
      } catch (err) {
        patchOrderPayment(id, 'payment_verified', previous, previous ? icon('check') + ' Payment Verified' : 'Payment unverified');
        showAdminToast((err && err.message) || 'Connection error. Payment verification was restored.', 'error');
      } finally {
        markOrderPending(id, false);
        refreshOpenOrderDrawer();
        inFlightOrders.delete(id);
      }
    }

    async function codConfirm(id, confirmed) {
      if (inFlightOrders.has(id)) return;
      const order = findOrder(id);
      if (!order || order.payment_method !== 'cod') return;
      const previous = !!order.cod_confirmed;
      inFlightOrders.add(id);
      closeAllStatusDropdowns(true);
      markOrderPending(id, true);
      patchOrderPayment(id, 'cod_confirmed', confirmed, confirmed ? icon('check') + ' COD Confirmed' : '');
      try {
        const res = await fetch('/api/orders/' + id + '/cod-confirm', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed })
        });
        if (res.status === 401) { patchOrderPayment(id, 'cod_confirmed', previous, previous ? icon('check') + ' COD Confirmed' : ''); return; }
        if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error || 'Failed to confirm COD.'); }
        const updated = await res.json();
        Object.assign(order, updated);
        patchOrderPayment(id, 'cod_confirmed', !!updated.cod_confirmed, updated.cod_confirmed ? icon('check') + ' COD Confirmed' : '');
        showAdminToast(updated.cod_confirmed ? 'COD payment confirmed.' : 'COD confirmation removed.', 'success');
      } catch (err) {
        patchOrderPayment(id, 'cod_confirmed', previous, previous ? icon('check') + ' COD Confirmed' : '');
        showAdminToast((err && err.message) || 'Connection error. COD confirmation was restored.', 'error');
      } finally {
        markOrderPending(id, false);
        refreshOpenOrderDrawer();
        inFlightOrders.delete(id);
      }
    }

    // Close dropdowns when clicking outside
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.status-dropdown')) closeAllStatusDropdowns(true);
    });


    // Order detail drawer: the row stays put; all facts and quick actions
    // live in a right-hand dialog with focus in, Escape out and a Tab trap.
    function renderOrderDrawer(id) {
      const drawer = document.getElementById('orderDrawer');
      const body = document.getElementById('orderDrawerBody');
      const title = document.getElementById('orderDrawerTitle');
      const order = findOrder(id);
      if (!drawer || !body) return;
      if (!order) {
        // Deleted (here or on another device) — say so plainly, never crash.
        if (title) title.textContent = 'Order not found';
        body.innerHTML = '<div class="drawer-missing" role="status"><h3>Order not found</h3>'
          + '<p>This order no longer exists. It may have been deleted just now, or on another device.</p>'
          + '<p>The list behind this panel has been refreshed.</p></div>';
        const actions = body.querySelector('.drawer-actions');
        if (actions) actions.remove();
        return;
      }
      title.textContent = order.order_number || ('Order #' + id);
      const st = (order.status || 'pending').toLowerCase();
      const next = NEXT_ORDER_STATUS[st];
      const items = Array.isArray(order.items) ? order.items : [];
      const pay = order.payment_method === 'bank' ? 'Bank Transfer' : order.payment_method === 'jazzcash' ? 'JazzCash' : 'COD';
      const date = (order.created_at || '').replace('T', ' ').slice(0, 16);
      const flow = [
        { key: 'pending', label: 'Order placed' },
        { key: 'awaiting_verification', label: 'Payment verification' },
        { key: 'confirmed', label: 'Confirmed' },
        { key: 'shipped', label: 'Shipped' },
        { key: 'delivered', label: 'Delivered' }
      ];
      const currentIndex = flow.findIndex(s => s.key === st);
      const timeline = st === 'cancelled'
        ? '<li class="done current">Cancelled — this order is closed.</li>'
        : flow.map((step, i) => {
            if (step.key === 'awaiting_verification' && order.payment_method === 'cod') return '';
            return '<li class="' + (i <= currentIndex ? 'done ' : '') + (i === currentIndex ? 'current' : '') + '">' + step.label + '</li>';
          }).join('');
      const itemRows = items.length ? items.map(it => {
        const metaParts = [];
        if (it.color) metaParts.push('Color: ' + esc(it.color));
        if (it.design) metaParts.push('Design: ' + esc(it.design));
        if (it.custom_size) {
          const mStr = Array.isArray(it.measurements) && it.measurements.length
            ? ' (' + it.measurements.map(m => `${esc(m.label)}: ${esc(m.value)} ${esc(m.unit)}`).join(', ') + ')'
            : '';
          metaParts.push('Custom size' + mStr);
        } else {
          metaParts.push('Size ' + esc(it.size || '—'));
        }
        metaParts.push('Qty ' + esc(it.qty || 1));
        metaParts.push(fmtRs(it.unit || 0) + ' each');
        return `
        <div class="drawer-item">
          ${it.image ? '<img src="' + esc(it.image) + '" alt="" loading="lazy" />' : '<span class="customer-avatar" aria-hidden="true">' + esc(customerInitials(it.name)) + '</span>'}
          <div><div class="di-name">${esc(it.name)}</div><div class="di-meta">${metaParts.join(' · ')}</div></div>
          <div class="di-total">${fmtRs(it.total != null ? it.total : (Number(it.unit || 0) * Number(it.qty || 1)))}</div>
        </div>`;
      }).join('') : '<p class="drawer-note">No line items were recorded for this order.</p>';
      body.innerHTML = `
        <div class="drawer-section">
          <span class="status-badge status-${esc(st)}"><span class="status-dot" aria-hidden="true"></span><span class="status-label">${ORDER_STATUS_LABELS[st] || st}</span></span>
          <p class="drawer-note">Placed <time datetime="${esc(order.created_at || '')}" title="${esc(date)}">${esc(relativeOrderTime(order.created_at))}</time> · ${esc(date)}</p>
        </div>
        <div class="drawer-section">
          <h3>Items</h3>
          ${itemRows}
          <div class="drawer-grid drawer-grid-spaced">
            <dl class="drawer-fact"><dt>Subtotal</dt><dd>${fmtRs(order.subtotal)}</dd></dl>
            <dl class="drawer-fact"><dt>Delivery</dt><dd>${order.shipping_pending && st !== 'cancelled' ? 'Confirmed by phone' : fmtRs(order.shipping)}</dd></dl>
            <dl class="drawer-fact"><dt>Total</dt><dd>${fmtRs(order.total)}</dd></dl>
            <dl class="drawer-fact"><dt>Payment</dt><dd>${esc(pay)}${order.payment_ref ? ' · ' + esc(order.payment_ref) : ''}</dd></dl>
          </div>
          <p class="drawer-note">${order.payment_method === 'cod' ? (order.cod_confirmed ? 'COD confirmed.' : 'COD not yet confirmed.') : (order.payment_verified ? 'Payment verified.' : 'Payment not yet verified.')}</p>
        </div>
        <div class="drawer-section">
          <h3>Delivery</h3>
          <div class="drawer-grid">
            <dl class="drawer-fact"><dt>Customer</dt><dd>${esc(order.customer_name)}</dd></dl>
            <dl class="drawer-fact"><dt>Phone</dt><dd>${esc(order.phone)}</dd></dl>
            <dl class="drawer-fact"><dt>Address</dt><dd>${esc(order.address || '—')}${order.city ? ', ' + esc(order.city) : ''}</dd></dl>
            <dl class="drawer-fact"><dt>Notes</dt><dd>${esc(order.notes || '—')}</dd></dl>
          </div>
        </div>
        <div class="drawer-section">
          <h3>Fulfilment progress</h3>
          <ol class="drawer-timeline">${timeline}</ol>
          <p class="drawer-note">Status history is not stored; this shows the current step.</p>
        </div>
        <div class="drawer-section">
          <h3>Quick actions</h3>
          <div class="drawer-actions">
            ${next ? '<button type="button" class="next-step-btn" data-action="advance-order" data-id="' + order.id + '" data-status="' + next + '">' + (ORDER_STATUS_VERB[next] || next) + '</button>' : ''}
            ${order.payment_method !== 'cod'
              ? '<button type="button" class="btn-secondary btn-sm" data-action="verify-payment" data-id="' + order.id + '" data-value="' + (order.payment_verified ? 'false' : 'true') + '">' + (order.payment_verified ? 'Remove verification' : 'Verify payment') + '</button>'
              : '<button type="button" class="btn-secondary btn-sm" data-action="cod-confirm" data-id="' + order.id + '" data-value="' + (order.cod_confirmed ? 'false' : 'true') + '">' + (order.cod_confirmed ? 'Undo COD confirmation' : 'Confirm COD') + '</button>'}
            <button type="button" class="btn-secondary btn-sm" data-action="order-status" data-id="${order.id}" data-status="cancelled">Cancel order</button>
            ${st === 'cancelled' ? `<button type="button" class="btn-danger btn-sm" data-action="open-delete-order" data-id="${order.id}" aria-label="Delete cancelled order ${esc(order.order_number)}">Delete cancelled order</button>` : ''}
          </div>
          <p class="drawer-note">${st === 'cancelled' ? 'A cancelled order can be deleted permanently (with a backup first). Its stock was already returned when it was cancelled.' : 'Only cancelled orders can be deleted. Cancel this order first.'}</p>
        </div>`;
    }
    function refreshOpenOrderDrawer() {
      const drawer = document.getElementById('orderDrawer');
      if (!drawer || drawer.hidden) return;
      const id = Number(drawer.dataset.orderId);
      if (id) renderOrderDrawer(id);
    }
    function openOrderDrawer(id) {
      const drawer = document.getElementById('orderDrawer');
      const backdrop = document.getElementById('orderDrawerBackdrop');
      const order = findOrder(id);
      if (!drawer || !backdrop || !order) return;
      orderDrawerReturnFocus = document.activeElement;
      drawer.dataset.orderId = String(id);
      renderOrderDrawer(id);
      backdrop.hidden = false;
      drawer.hidden = false;
      const close = drawer.querySelector('.drawer-close');
      if (close) close.focus();
    }
    function closeOrderDrawer() {
      const drawer = document.getElementById('orderDrawer');
      const backdrop = document.getElementById('orderDrawerBackdrop');
      if (!drawer || drawer.hidden) return;
      drawer.hidden = true;
      if (backdrop) backdrop.hidden = true;
      delete drawer.dataset.orderId;
      if (orderDrawerReturnFocus && typeof orderDrawerReturnFocus.focus === 'function') orderDrawerReturnFocus.focus();
      orderDrawerReturnFocus = null;
    }

    // ================================================================
    // PRODUCT SEARCH / FILTER
    // ================================================================
    function filterProducts() {
      const q = (document.getElementById('productSearch').value || '').toLowerCase().trim();
      const cat = document.getElementById('productCategoryFilter').value;
      let filtered = products;
      if (q) filtered = filtered.filter(p => p.name.toLowerCase().includes(q));
      if (cat) filtered = filtered.filter(p => p.category === cat);
      renderProductList(filtered);
    }
    function clearProductFilters() {
      document.getElementById('productSearch').value = '';
      document.getElementById('productCategoryFilter').value = '';
      renderProductList(products);
    }

    // ================================================================
    // STOCK INLINE EDIT
    // ================================================================
    function startStockEdit(id, span) {
      const p = products.find(x => x.id === id);
      if (!p) return;
      // Per-size or per-color stock is edited in the product form.
      if (p.size_stock || p.color_stock_enabled) { editProduct(id); return; }
      const current = (p.stock_qty != null && p.stock_qty !== '') ? p.stock_qty : '';
      span.outerHTML = '<div class="stock-qty-cell" data-editing="' + id + '">' +
        '<input class="stock-qty-input" type="number" min="0" step="1" value="' + current + '" data-keys="stock-edit" data-id="' + id + '" autofocus />' +
        '<button class="stock-qty-save" data-action="save-stock" data-id="' + id + '" title="Save">' + icon('check') + '</button>' +
        '<button class="stock-qty-cancel" data-action="cancel-stock" data-id="' + id + '" title="Cancel">' + icon('x') + '</button>' +
        '</div>';
      document.querySelector('[data-editing="' + id + '"] .stock-qty-input').focus();
    }
    async function saveStockEdit(id) {
      const cell = document.querySelector('[data-editing="' + id + '"]');
      if (!cell) return;
      const val = cell.querySelector('.stock-qty-input').value;
      // An empty box means "no change" — silently writing 0 would sell the
      // product out. Type a number (0 explicitly clears stock) to save.
      if (val === '') { cancelStockEdit(id); return; }
      try {
        const res = await fetch('/api/products/' + id + '/stock-qty', {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stock_qty: Number(val) })
        });
        if (res.ok) { const data = await res.json(); const p = products.find(x => x.id === id); if (p) { p.stock_qty = data.stock_qty; p.in_stock = data.in_stock; } await loadProducts(); refreshStatsIfNeeded(); }
        else if (res.status !== 401) { const d = await res.json().catch(() => ({})); showAdminToast(d.error || 'Failed to update stock.', 'error'); cancelStockEdit(id); }
      } catch (e) { showAdminToast('Connection error.', 'error'); cancelStockEdit(id); }
    }
    function cancelStockEdit(id) { filterProducts(); }

    // ================================================================
    // ORDER FILTER + SORT
    // ================================================================
    let allOrders = [];
    let orderSortAsc = false;
    let orderTotal = 0;
    let orderOffset = 0;
    let orderPageSize = 50;
    let orderHasMore = false;
    let orderLoading = false;
    let orderSearchTimer = null;
    let orderStatsTimer = null;
    let orderStatusCounts = {};
    let orderDrawerReturnFocus = null;
    // A guard per order: two different rows can be patched at once, but one
    // row can never be submitted twice (including rapid Undo/next-step clicks).
    const inFlightOrders = new Set();
    // Tokens for in-page toasts and the in-page stock confirmation dialog.
    const adminToasts = new Map();
    let orderConfirmRequest = null;
    let orderConfirmReturnFocus = null;
    let toastSeq = 0;

    // ================================================================
    // SALES SUMMARY
    // ================================================================
    const SALES_VALUE_IDS = ['salesRevToday', 'salesRevWeek', 'salesRevMonth', 'salesBestProduct'];
    async function loadSalesSummary() {
      setValuesLoading(SALES_VALUE_IDS, true);
      try {
        const res = await fetch('/api/admin/stats/sales');
        if (!res.ok) { setValuesLoading(SALES_VALUE_IDS, false); return; }
        const s = await res.json();
        setValuesLoading(SALES_VALUE_IDS, false);
        document.getElementById('salesRevToday').textContent = fmtRs(s.revenueToday);
        document.getElementById('salesRevWeek').textContent = fmtRs(s.revenueWeek);
        document.getElementById('salesRevMonth').textContent = fmtRs(s.revenueMonth);
        const bs = document.getElementById('salesBestProduct');
        if (s.bestProduct && s.bestProduct.units > 0) { bs.innerHTML = esc(s.bestProduct.name) + '<span class="best-seller-units">(' + s.bestProduct.units + ' sold)</span>'; } else { bs.textContent = '—'; }
        const sc = document.getElementById('salesStatusCounts');
        const statuses = ['pending','awaiting_verification','confirmed','shipped','delivered','cancelled'];
        const colors = {pending:'dot-pending',awaiting_verification:'dot-pending',confirmed:'dot-confirmed',shipped:'dot-shipped',delivered:'dot-delivered',cancelled:'dot-cancelled'};
        const labels = {pending:'Pending',awaiting_verification:'Awaiting Payment',confirmed:'Confirmed',shipped:'Shipped',delivered:'Delivered',cancelled:'Cancelled'};
        sc.innerHTML = statuses.map(st => { const count = (s.ordersByStatus && s.ordersByStatus[st]) || 0; return '<span class="status-chip"><span class="dot ' + colors[st] + '"></span>' + count + ' ' + labels[st] + '</span>'; }).join('');
      } catch (err) {
        setValuesLoading(SALES_VALUE_IDS, false);
      }
    }

    // ================================================================
    // REVIEW MODERATION
    // ================================================================
    let allReviews = [];
    let reviewFilter = 'pending';
    let adminReviewSettingsState = { reviews_enabled: true, reviews_require_order: true, review_invite_enabled: true };

    function syncAdminReviewSettingsUi(state) {
      if (state && typeof state === 'object') {
        if (typeof state.reviews_enabled === 'boolean') adminReviewSettingsState.reviews_enabled = state.reviews_enabled;
        if (typeof state.reviews_require_order === 'boolean') adminReviewSettingsState.reviews_require_order = state.reviews_require_order;
        if (typeof state.review_invite_enabled === 'boolean') adminReviewSettingsState.review_invite_enabled = state.review_invite_enabled;
      }
      const enabled = adminReviewSettingsState.reviews_enabled !== false;
      const requireOrder = adminReviewSettingsState.reviews_require_order !== false;
      const inviteEnabled = adminReviewSettingsState.review_invite_enabled !== false;
      ['reviewsEnabledToggle', 'settingsReviewsEnabled'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.checked = enabled;
      });
      ['reviewsRequireOrderToggle', 'settingsReviewsRequireOrder'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
          el.checked = requireOrder;
          el.disabled = !enabled;
        }
      });
      ['reviewsRequireOrderWrap', 'settingsReviewsRequireOrderWrap'].forEach(id => {
        const wrap = document.getElementById(id);
        if (wrap) wrap.classList.toggle('is-disabled', !enabled);
      });
      // The delivered review request is only meaningful while reviews exist.
      ['reviewsReviewInviteToggle', 'settingsReviewInvite'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
          el.checked = inviteEnabled;
          el.disabled = !enabled;
        }
      });
      ['reviewsReviewInviteWrap', 'settingsReviewInviteWrap'].forEach(id => {
        const wrap = document.getElementById(id);
        if (wrap) wrap.classList.toggle('is-disabled', !enabled);
      });
    }

    async function loadAdminReviewSettings() {
      try {
        const res = await fetch('/api/admin/review-settings?_=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        syncAdminReviewSettingsUi(data);
      } catch (e) { /* keep defaults */ }
    }

    async function saveAdminReviewSetting(el) {
      if (!el) return;
      const id = el.id;
      const patch = {};
      if (id === 'reviewsEnabledToggle' || id === 'settingsReviewsEnabled') {
        patch.reviews_enabled = Boolean(el.checked);
      } else if (id === 'reviewsRequireOrderToggle' || id === 'settingsReviewsRequireOrder') {
        patch.reviews_require_order = Boolean(el.checked);
      } else if (id === 'reviewsReviewInviteToggle' || id === 'settingsReviewInvite') {
        patch.review_invite_enabled = Boolean(el.checked);
      } else {
        return;
      }
      const prev = { ...adminReviewSettingsState };
      syncAdminReviewSettingsUi({ ...prev, ...patch });
      try {
        const res = await fetch('/api/admin/review-settings', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          syncAdminReviewSettingsUi(prev);
          showAdminToast(data.error || 'Could not update review settings.', 'error');
          return;
        }
        syncAdminReviewSettingsUi(data);
        if (Object.prototype.hasOwnProperty.call(patch, 'review_invite_enabled')) {
          showAdminToast(data.review_invite_enabled === false
            ? 'Review requests off. Delivered emails are plain status updates again.'
            : 'Review requests on. The next order delivered will invite a review.', 'success');
        } else {
          showAdminToast('Review settings updated.', 'success');
        }
      } catch (e) {
        syncAdminReviewSettingsUi(prev);
        showAdminToast('Connection error while saving review settings.', 'error');
      }
    }

    function setReviewFilter(f) { reviewFilter = f; document.querySelectorAll('.reviews-toolbar .period-btn').forEach(b => b.classList.toggle('active', b.dataset.rf === f)); renderReviews(); }
    async function loadReviews() {
      loadAdminReviewSettings();
      const listEl = document.getElementById('reviewsList');
      if (listEl && !allReviews.length) setListLoading(listEl, skeletonRows(4, { thumb: false }));
      try {
        const res = await fetch('/api/reviews/all');
        if (!res.ok) { listEl.innerHTML = '<div class="empty-state">Failed to load reviews.</div>'; return; }
        allReviews = await res.json(); renderReviews();
      } catch (e) { document.getElementById('reviewsList').innerHTML = '<div class="empty-state">Could not load reviews.</div>'; }
      finally { clearListBusy(document.getElementById('reviewsList')); }
    }
    function productName(pid) { const p = products.find(x => String(x.id) === String(pid)); return p ? p.name : ('Product #' + pid); }
    function renderReviews() {
      const list = document.getElementById('reviewsList'); if (!list) return;
      const rows = allReviews.filter(r => r.status === reviewFilter);
      if (!rows.length) { list.innerHTML = '<div class="empty-state">No ' + reviewFilter + ' reviews.</div>'; return; }
      list.innerHTML = rows.map(r => {
        const metaOrder = r.order_number ? ' · ' + esc(r.order_number) : ' · Open review';
        let imgs = Array.isArray(r.images) ? r.images : [];
        if (!imgs.length && r.images_json) {
          try { const parsed = JSON.parse(r.images_json); if (Array.isArray(parsed)) imgs = parsed; } catch (e) { imgs = []; }
        }
        const imgsHtml = imgs.length
          ? '<div class="admin-review-images">' + imgs.map((url, idx) => '<a href="' + esc(url) + '" target="_blank" rel="noopener" class="admin-review-img-link" aria-label="View review photo ' + (idx + 1) + '"><img src="' + esc(url) + '" alt="Review photo ' + (idx + 1) + '" loading="lazy" /></a>').join('') + '</div>'
          : '';
        return '<div class="review-row"><div class="review-top"><span class="review-prod">' + esc(productName(r.product_id)) + '</span><span class="review-stars">' + starRating(r.rating) + '</span><span class="review-meta">' + esc(r.customer_name || 'Customer') + metaOrder + '</span></div>' + (r.comment ? '<p class="review-comment">' + esc(r.comment) + '</p>' : '<p class="review-comment dim">(no comment)</p>') + imgsHtml + '<div class="review-actions">' + (r.status !== 'approved' ? '<button class="approve-btn" data-action="review-status" data-id="' + r.id + '" data-status="approved">' + icon('check') + ' Approve</button>' : '') + (r.status !== 'rejected' ? '<button class="reject-btn" data-action="review-status" data-id="' + r.id + '" data-status="rejected">' + icon('x') + ' Reject</button>' : '') + '<button class="delete-btn" data-action="delete-review" data-id="' + r.id + '">Delete</button></div></div>';
      }).join('');
    }
    async function setReviewStatus(id, status) {
      try {
        const res = await fetch('/api/reviews/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
        if (res.ok) loadReviews();
        else if (res.status !== 401) { const d = await res.json().catch(() => ({})); showAdminToast(d.error || 'Failed to update review.', 'error'); }
      } catch (e) { showAdminToast('Connection error.', 'error'); }
    }
    function deleteReview(id) {
      askAdminConfirm('Delete this review permanently?', () => deleteReviewConfirmed(id), 'Delete review');
    }
    async function deleteReviewConfirmed(id) {
      try {
        const res = await fetch('/api/reviews/' + id, { method: 'DELETE' });
        if (res.ok) loadReviews();
        else if (res.status !== 401) { const d = await res.json().catch(() => ({})); showAdminToast(d.error || 'Failed to delete review.', 'error'); }
      } catch (e) { showAdminToast('Connection error.', 'error'); }
    }

    // ================================================================
    // P&L REPORTS (Chart.js)
    // ================================================================
    let pnlChart = null;
    let pnlPeriod = 'daily';

    function setPnlPeriod(period) {
      pnlPeriod = period;
      // Scope to the P&L toggle — an unscoped '.period-btn' query also matched
      // the Reviews filter pills and stripped their active highlight.
      document.querySelectorAll('.period-toggle .period-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.period === period);
      });
      loadPnlStats();
    }

    function fmtRs(n) {
      return 'Rs. ' + Number(n || 0).toLocaleString('en-IN');
    }

    const PNL_VALUE_IDS = ['pnlRevenue', 'pnlCost', 'pnlProfit'];
    async function loadPnlStats() {
      const emptyEl = document.getElementById('pnlEmpty');
      if (emptyEl) emptyEl.classList.remove('show');
      setValuesLoading(PNL_VALUE_IDS, true);
      try {
        const res = await fetch('/api/admin/stats/pnl?period=' + pnlPeriod);
        if (!res.ok) { setValuesLoading(PNL_VALUE_IDS, false); return; }
        const data = await res.json();
        setValuesLoading(PNL_VALUE_IDS, false);

        // Summary cards populate regardless of whether Chart.js loaded — the
        // old `if (!window.Chart) return` up-front blanked the whole tab.
        document.getElementById('pnlRevenue').textContent = fmtRs(data.summary.revenue);
        document.getElementById('pnlCost').textContent = fmtRs(data.summary.cost);
        document.getElementById('pnlProfit').textContent = fmtRs(data.summary.profit);
        const profitEl = document.getElementById('pnlProfit');
        profitEl.style.color = data.summary.profit >= 0 ? 'var(--green)' : 'var(--red)';

        const hasData = data.revenue.some(v => v !== 0) || data.cost.some(v => v !== 0);
        if (!hasData) {
          if (pnlChart) { pnlChart.destroy(); pnlChart = null; }
          if (emptyEl) emptyEl.classList.add('show');
          return;
        }
        if (!window.Chart) return; // chart lib failed to load — keep the summary

        const ctx = document.getElementById('pnlChart').getContext('2d');
        if (pnlChart) pnlChart.destroy();

        // Chart colours follow the active token set, so the light dashboard
        // and the optional dark theme read from the same CSS variables.
        const token = (name, fallback) => {
          const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
          return value || fallback;
        };
        const gridColor = token('--border', '#E6E7EB');
        const tickColor = token('--text-muted', '#6B7280');
        const tooltipBg = token('--bg-card', '#FFFFFF');
        pnlChart = new Chart(ctx, {
          type: 'bar',
          data: {
            labels: data.labels,
            datasets: [
              { label: 'Revenue', data: data.revenue, backgroundColor: token('--green', '#0E7C55'), borderRadius: 6, borderSkipped: false, maxBarThickness: 18 },
              { label: 'Cost', data: data.cost, backgroundColor: token('--red', '#E8232F'), borderRadius: 6, borderSkipped: false, maxBarThickness: 18 },
              { label: 'Profit', data: data.profit, backgroundColor: token('--accent', '#8B5CF6'), borderRadius: 6, borderSkipped: false, maxBarThickness: 18 }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            animation: { duration: 180, easing: 'easeOutQuart' },
            plugins: {
              legend: {
                position: 'top',
                labels: {
                  color: tickColor,
                  font: { family: 'Archivo', size: 11, weight: '600' },
                  usePointStyle: true,
                  pointStyle: 'rectRounded',
                  padding: 18,
                  boxWidth: 12
                }
              },
              tooltip: {
                backgroundColor: tooltipBg,
                titleColor: token('--text-primary', '#111827'),
                bodyColor: tickColor,
                borderColor: gridColor,
                borderWidth: 1,
                padding: 12,
                titleFont: { family: 'Archivo', size: 12, weight: '700' },
                bodyFont: { family: 'Archivo', size: 11 },
                displayColors: true,
                callbacks: {
                  label: (c) => ' ' + c.dataset.label + ': ' + fmtRs(c.parsed.y)
                }
              }
            },
            scales: {
              x: {
                grid: { color: gridColor, drawBorder: false },
                ticks: { color: tickColor, font: { family: 'Archivo', size: 10 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 }
              },
              y: {
                beginAtZero: true,
                grid: { color: gridColor, drawBorder: false },
                ticks: {
                  color: tickColor,
                  font: { family: 'Archivo', size: 10 },
                  callback: (v) => 'Rs. ' + Number(v).toLocaleString('en-IN')
                }
              }
            }
          }
        });
      } catch (err) {
        // Non-fatal: leave the chart empty rather than breaking the tab
        setValuesLoading(PNL_VALUE_IDS, false);
      }
    }

    // ================================================================
    // DARK MODE TOGGLE
    // ================================================================
    function toggleTheme() {
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (isDark) {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('kage-admin-theme', 'light');
      } else {
        document.documentElement.setAttribute('data-theme', 'dark');
        localStorage.setItem('kage-admin-theme', 'dark');
      }
      updateThemeIcon();
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = isDark ? '#F3F4F6' : '#0F1117';
    }
    function updateThemeIcon() {
      const icon = document.querySelector('.theme-toggle-icon');
      if (!icon) return;
      icon.textContent = document.documentElement.getAttribute('data-theme') === 'dark' ? '\u263E' : '\u2600';
    }
    // Restore saved theme + icon on load
    (function() {
      const saved = localStorage.getItem('kage-admin-theme');
      if (saved === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      document.addEventListener('DOMContentLoaded', updateThemeIcon);
    })();

    // ================================================================
    // TABS
    // ================================================================
    const sectionTitles = {dashboard:'Dashboard',products:'Products',upload:'Quick Upload',add:'Add Product',homepage:'Homepage Cards',orders:'Orders',reviews:'Reviews',reports:'Reports',settings:'Settings'};
    function switchSection(name) {
      document.querySelectorAll('.sidebar-item').forEach(item => {
        item.classList.toggle('active', item.dataset.section === name);
      });
      const titleEl = document.getElementById('sectionTitle');
      if (titleEl) titleEl.textContent = sectionTitles[name] || name;
      const mobileSection = document.getElementById('mobileAdminSection');
      if (mobileSection) mobileSection.value = name;
      const dashSection = document.getElementById('section-dashboard');
      if (dashSection) dashSection.classList.remove('active');
      document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
      if (name === 'dashboard') { if (dashSection) dashSection.classList.add('active'); }
      else { const tabEl = document.getElementById('tab-' + name); if (tabEl) tabEl.classList.add('active'); }
      if (name === 'products') loadProducts();
      if (name === 'orders') { loadOrders(); loadDashboardStats(); refreshCancelledCount(); }
      if (name === 'reports') { loadPnlStats(); loadSalesSummary(); }
      if (name === 'reviews') loadReviews();
      if (name === 'homepage') loadCategoryCards();
      if (name === 'settings') { loadAdminAccounts(); loadAdminReviewSettings(); }
    }

    async function loadAdminAccounts() {
      const list = document.getElementById('adminAccountsList');
      if (!list) return;
      try {
        const res = await fetch('/api/admin/accounts?_=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        const admins = Array.isArray(data && data.admins) ? data.admins : [];
        list.innerHTML = admins.map(function(a) {
          const added = a.created_at ? 'Added ' + esc(String(a.created_at).replace('T', ' ').slice(0, 10)) : '';
          return '<li class="admin-account-item"><span>' + esc(a.email || '') + '</span>'
            + (added ? '<span class="admin-account-meta">' + added + '</span>' : '') + '</li>';
        }).join('');
      } catch (e) { /* leave existing list */ }
    }

    async function handleCreateAdmin(e) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      const emailEl = document.getElementById('newAdminEmail');
      const pwEl = document.getElementById('newAdminPassword');
      const errEl = document.getElementById('createAdminError');
      const submitBtn = document.getElementById('createAdminSubmit');
      if (errEl) errEl.textContent = '';
      const email = emailEl ? emailEl.value.trim().toLowerCase() : '';
      const password = pwEl ? pwEl.value : '';
      if (!email || !password) {
        if (errEl) errEl.textContent = 'Email and password are required.';
        return;
      }
      if (password.length < 14) {
        if (errEl) errEl.textContent = 'Password must be at least 14 characters.';
        return;
      }
      btnLoading(submitBtn, true, 'Adding…');
      try {
        const res = await fetch('/api/admin/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email, password: password })
        });
        const data = await res.json().catch(function() { return {}; });
        if (!res.ok) {
          if (errEl) errEl.textContent = data.error || 'Could not create admin account.';
          return;
        }
        if (emailEl) emailEl.value = '';
        if (pwEl) pwEl.value = '';
        showAdminToast('Admin account added for ' + email + '. Existing admins are unchanged.', 'success');
        loadAdminAccounts();
      } catch (err) {
        if (errEl) errEl.textContent = 'Connection error. Please try again.';
      } finally {
        btnLoading(submitBtn, false);
      }
    }

    // ================================================================
    // DESTRUCTIVE ORDER DELETION (Task 2)
    // ----------------------------------------------------------------
    // Three actions, one flow: Download backup → type the phrase → admin
    // password → delete. The delete call carries the token the prepare call
    // returned; the server refuses it unless a backup of exactly these orders
    // exists and nothing changed since. Every modal traps focus, returns it to
    // the button that opened it, and can be dismissed with Escape.
    // ================================================================
    const DELETE_FLOWS = {
      all: {
        modalId: 'clearOrdersModal',
        phraseInputId: 'clearOrdersPhrase',
        passwordId: 'clearOrdersPassword',
        submitId: 'clearOrdersSubmit',
        statusId: 'clearOrdersBackupStatus',
        errorId: 'clearOrdersError',
        countId: 'clearOrdersCount',
        backupBtnId: 'clearOrdersBackupBtn',
        phrase: 'DELETE ALL ORDERS',
        endpoint: '/api/orders/all',
        scope: 'all'
      },
      cancelled: {
        modalId: 'deleteCancelledModal',
        phraseInputId: 'deleteCancelledPhrase',
        passwordId: 'deleteCancelledPassword',
        submitId: 'deleteCancelledSubmit',
        statusId: 'deleteCancelledBackupStatus',
        errorId: 'deleteCancelledError',
        countId: 'deleteCancelledCount',
        backupBtnId: 'deleteCancelledBackupBtn',
        phrase: 'DELETE CANCELLED ORDERS',
        endpoint: '/api/orders/cancelled',
        scope: 'cancelled'
      },
      single: {
        modalId: 'deleteOrderModal',
        phraseInputId: 'deleteOrderPhrase',
        passwordId: 'deleteOrderPassword',
        submitId: 'deleteOrderSubmit',
        statusId: 'deleteOrderBackupStatus',
        errorId: 'deleteOrderError',
        summaryId: 'deleteOrderSummary',
        backupBtnId: 'deleteOrderBackupBtn',
        phrase: 'DELETE CANCELLED ORDER',
        endpoint: '/api/orders',
        scope: 'single'
      }
    };
    // Per-flow runtime state: the backup token, the set it covers, and whether
    // the download really happened (the confirm button only unlocks then).
    const deleteFlowState = {};
    let deleteFlowBusy = false;
    let deleteCancelledCountValue = null;

    function flowState(kind) {
      const def = DELETE_FLOWS[kind];
      if (!deleteFlowState[kind]) deleteFlowState[kind] = { token: null, orderId: null, count: 0, downloaded: false, returnFocus: null };
      return deleteFlowState[kind];
    }
    function $id(id) { return document.getElementById(id); }

    // A real download: build the files the server returned and hand them to
    // the browser. jsdom (tests) has no URL.createObjectURL, so that path is
    // reported as "prepared" without a click-through.
    function saveBackupFiles(files) {
      if (!files || !files.csv || typeof document === 'undefined') return false;
      let clicked = 0;
      for (const file of [files.csv, files.json]) {
        if (!file || !file.content) continue;
        const blob = new Blob([file.content], { type: file.type || (String(file.name).endsWith('.json') ? 'application/json' : 'text/csv') });
        let url = '';
        try { url = URL.createObjectURL(blob); } catch (e) { url = ''; }
        if (!url) continue;
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name || 'kage-orders-backup.csv';
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* already gone */ } }, 1500);
        clicked++;
      }
      return clicked > 0;
    }

    function setBackupStatus(kind, message, state) {
      const el = $id(DELETE_FLOWS[kind].statusId);
      if (!el) return;
      el.textContent = message || '';
      el.classList.toggle('is-ready', state === 'ready');
      el.classList.toggle('is-error', state === 'error');
    }

    function syncDeleteSubmit(kind) {
      const def = DELETE_FLOWS[kind];
      const state = flowState(kind);
      const input = $id(def.phraseInputId);
      const submit = $id(def.submitId);
      if (!input || !submit) return;
      const phraseOk = input.value === def.phrase;
      const countOk = kind === 'all' || state.count > 0;
      submit.disabled = deleteFlowBusy || !phraseOk || !state.downloaded || !countOk;
    }

    // Editing the phrase only ever re-arms this gate. The backup stays valid,
    // so a typo does not force a second download.
    function onDeletePhraseInput(kind) {
      syncDeleteSubmit(kind);
    }

    async function refreshCancelledCount() {
      // Every derived call is guarded: a destroyed page / aborted teardown must
      // never throw from a background refresh.
      try {
        const res = await fetch('/api/admin/orders/count?status=cancelled&_=' + Date.now(), { cache: 'no-store' });
        if (!res || !res.ok) throw new Error('count failed');
        const data = await res.json().catch(() => ({}));
        deleteCancelledCountValue = Number(data && data.count) || 0;
      } catch (e) {
        deleteCancelledCountValue = null;
      }
      if (typeof document === 'undefined' || !document) return deleteCancelledCountValue;
      // Both delete-cancelled entry points reflect the live count: the modal
      // explains it, the toolbar button is disabled at zero.
      document.querySelectorAll('[data-action="open-delete-cancelled"]').forEach(btn => {
        if (btn.tagName !== 'BUTTON') return;
        if (deleteCancelledCountValue === null) { btn.removeAttribute('disabled'); btn.removeAttribute('aria-disabled'); return; }
        btn.disabled = deleteCancelledCountValue === 0;
        btn.setAttribute('aria-disabled', deleteCancelledCountValue === 0 ? 'true' : 'false');
        btn.title = deleteCancelledCountValue === 0
          ? 'No cancelled orders to delete'
          : `Delete ${deleteCancelledCountValue} cancelled order(s) — nothing else is touched`;
        const label = btn.querySelector('.delete-cancelled-count');
        if (label) label.textContent = String(deleteCancelledCountValue);
      });
      const countEl = $id('deleteCancelledCount');
      if (countEl) {
        countEl.textContent = deleteCancelledCountValue === null
          ? 'Could not load the live cancelled count — nothing will be deleted until it loads.'
          : (deleteCancelledCountValue === 0
            ? 'There are no cancelled orders to delete.'
            : `This will delete ${deleteCancelledCountValue} cancelled order${deleteCancelledCountValue === 1 ? '' : 's'}. No stock is changed.`);
      }
      return deleteCancelledCountValue;
    }

    async function openClearOrdersModal() {
      const def = DELETE_FLOWS.all;
      const modal = $id(def.modalId);
      if (!modal) return;
      const state = flowState('all');
      state.returnFocus = document.activeElement;
      state.token = null;
      state.downloaded = false;
      state.count = 0;
      modal.hidden = false;
      const phrase = $id(def.phraseInputId);
      const password = $id(def.passwordId);
      const error = $id(def.errorId);
      const countEl = $id(def.countId);
      const backupBtn = $id(def.backupBtnId);
      if (phrase) { phrase.value = ''; phrase.readOnly = false; }
      if (password) password.value = '';
      if (error) error.textContent = '';
      if (backupBtn) { backupBtn.disabled = false; backupBtn.textContent = 'Step 1 — Download backup'; }
      setBackupStatus('all', '');
      syncDeleteSubmit('all');
      if (phrase) phrase.focus();
      if (countEl) countEl.textContent = 'Checking live order count…';
      try {
        const res = await fetch('/api/admin/orders/count');
        if (!res.ok) throw new Error('count failed');
        const data = await res.json();
        state.count = Number(data.count || 0);
        if (countEl) {
          countEl.textContent = state.count === 0
            ? 'There are no orders to delete.'
            : `This will delete ${state.count} order${state.count === 1 ? '' : 's'}. Stock will be restored on active orders.`;
        }
      } catch (e) {
        if (countEl) countEl.textContent = 'Could not load the live count; no order can be deleted until it loads.';
      }
      syncDeleteSubmit('all');
    }

    async function openDeleteCancelledModal() {
      const def = DELETE_FLOWS.cancelled;
      const modal = $id(def.modalId);
      if (!modal) return;
      const state = flowState('cancelled');
      state.returnFocus = document.activeElement;
      state.token = null;
      state.downloaded = false;
      state.count = 0;
      modal.hidden = false;
      const phrase = $id(def.phraseInputId);
      const password = $id(def.passwordId);
      const error = $id(def.errorId);
      const backupBtn = $id(def.backupBtnId);
      if (phrase) phrase.value = '';
      if (password) password.value = '';
      if (error) error.textContent = '';
      if (backupBtn) { backupBtn.disabled = false; backupBtn.textContent = 'Step 1 — Download backup'; }
      setBackupStatus('cancelled', '');
      syncDeleteSubmit('cancelled');
      const countEl = $id(def.countId);
      if (countEl) countEl.textContent = 'Checking the live cancelled count…';
      const live = await refreshCancelledCount();
      state.count = live === null ? 0 : live;
      if (state.count > 0 && phrase) phrase.focus();
      else if (backupBtn) backupBtn.disabled = state.count === 0;
      syncDeleteSubmit('cancelled');
    }

    function openDeleteOrderModal(orderId) {
      const def = DELETE_FLOWS.single;
      const modal = $id(def.modalId);
      const order = findOrder(orderId);
      if (!modal || !order) return;
      const state = flowState('single');
      state.returnFocus = document.activeElement;
      state.token = null;
      state.downloaded = false;
      state.orderId = Number(orderId);
      state.count = 1;
      modal.hidden = false;
      const phrase = $id(def.phraseInputId);
      const password = $id(def.passwordId);
      const error = $id(def.errorId);
      const backupBtn = $id(def.backupBtnId);
      const summary = $id(def.summaryId);
      if (phrase) phrase.value = '';
      if (password) password.value = '';
      if (error) error.textContent = '';
      if (backupBtn) { backupBtn.disabled = false; backupBtn.textContent = 'Step 1 — Download backup'; }
      if (summary) summary.textContent = `This will delete ${order.order_number || ('#' + orderId)} — a cancelled order. No stock is changed.`;
      setBackupStatus('single', '');
      syncDeleteSubmit('single');
      if (phrase) phrase.focus();
    }

    function closeDeleteFlow(kind) {
      const def = DELETE_FLOWS[kind];
      const modal = $id(def.modalId);
      if (!modal || modal.hidden) return;
      modal.hidden = true;
      const state = flowState(kind);
      state.token = null;
      state.downloaded = false;
      if (state.returnFocus && typeof state.returnFocus.focus === 'function') {
        try { state.returnFocus.focus(); } catch (e) { /* detached row */ }
      }
      state.returnFocus = null;
    }

    // Step 1 — ask the server to hash the set and hand back the backup bytes.
    async function prepareOrderBackup(kind, trigger) {
      const def = DELETE_FLOWS[kind];
      const state = flowState(kind);
      const errorEl = $id(def.errorId);
      const backupBtn = $id(def.backupBtnId) || trigger;
      if (errorEl) errorEl.textContent = '';
      if (backupBtn) { backupBtn.disabled = true; backupBtn.textContent = 'Preparing backup…'; }
      setBackupStatus(kind, 'Preparing the backup — nothing is deleted by this step.');
      try {
        const res = await fetch('/api/admin/orders/backup/prepare', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: def.scope, orderId: kind === 'single' ? state.orderId : null })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setBackupStatus(kind, data.error || 'The backup could not be prepared. Nothing was deleted.', 'error');
          if (errorEl) errorEl.textContent = data.error || 'The backup could not be prepared. Nothing was deleted.';
          return false;
        }
        state.token = data.token;
        state.count = Number(data.count) || 0;
        if (kind === 'cancelled') { deleteCancelledCountValue = state.count; }
        const saved = saveBackupFiles(data.files);
        state.downloaded = true;
        const what = kind === 'single' ? 'this order' : `${state.count} order${state.count === 1 ? '' : 's'}`;
        setBackupStatus(kind, `Backup ready — ${what} (CSV + JSON). ${saved ? 'Your browser is saving the files; keep them.' : 'Download the CSV/JSON above and keep it.'} You can now confirm.`, 'ready');
        if (backupBtn) backupBtn.textContent = 'Step 1 ✓ Backup downloaded';
        const phrase = $id(def.phraseInputId);
        if (phrase && document.activeElement !== phrase) phrase.focus();
        return true;
      } catch (e) {
        setBackupStatus(kind, 'Connection error while preparing the backup. Nothing was deleted.', 'error');
        if (errorEl) errorEl.textContent = 'Connection error while preparing the backup. Nothing was deleted.';
        return false;
      } finally {
        if (backupBtn) {
          backupBtn.disabled = state.downloaded || state.count === 0;
          if (!state.downloaded) backupBtn.textContent = 'Step 1 — Download backup';
        }
        syncDeleteSubmit(kind);
      }
    }

    function deletionMessage(cleared, restoredLines, restoredOrders) {
      let message = `Deleted ${cleared} order${cleared === 1 ? '' : 's'}.`;
      if (restoredOrders > 0 || restoredLines > 0) {
        message += ` Returned ${restoredLines} unit${restoredLines === 1 ? '' : 's'} to stock across ${restoredOrders} active order${restoredOrders === 1 ? '' : 's'}.`;
      } else {
        message += ' No stock was changed.';
      }
      return message;
    }

    // Refresh every derived view without a manual reload: the orders list and
    // its status tabs, the dashboard KPIs, the P&L chart and sales summary.
    function refreshAfterDeletion(options) {
      const opts = options || {};
      if (opts.reloadOrders) {
        allOrders = [];
        orderOffset = 0;
        orderHasMore = false;
        orderStatusCounts = {};
        loadOrders();
      } else {
        filterOrders();
      }
      updateOrderTabs();
      if (typeof loadDashboardStats === 'function') loadDashboardStats();
      if (typeof loadPnlStats === 'function') loadPnlStats();
      if (typeof loadSalesSummary === 'function') loadSalesSummary();
      refreshCancelledCount();
    }

    async function confirmDeleteFlow(kind) {
      const def = DELETE_FLOWS[kind];
      const state = flowState(kind);
      const phrase = $id(def.phraseInputId);
      const password = $id(def.passwordId);
      const errorEl = $id(def.errorId);
      const submit = $id(def.submitId);
      if (!phrase || phrase.value !== def.phrase) {
        if (errorEl) errorEl.textContent = `Type ${def.phrase} exactly.`;
        syncDeleteSubmit(kind);
        return;
      }
      if (!state.downloaded || !state.token) {
        if (errorEl) errorEl.textContent = 'Download the backup first — that is what makes this deletion safe.';
        syncDeleteSubmit(kind);
        return;
      }
      if (!password || !password.value) {
        if (errorEl) errorEl.textContent = 'Enter your admin password.';
        return;
      }
      if (deleteFlowBusy) return;
      deleteFlowBusy = true;
      syncDeleteSubmit(kind);
      if (submit) submit.textContent = 'Deleting…';
      if (errorEl) errorEl.textContent = '';
      try {
        const endpoint = kind === 'single' ? `${def.endpoint}/${state.orderId}` : def.endpoint;
        const res = await fetch(endpoint, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phrase: def.phrase, password: password.value, backupToken: state.token })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (errorEl) errorEl.textContent = data.error || 'Could not delete. Nothing was deleted.';
          // A 409 means the set changed or the token expired: the old backup
          // no longer vouches for the current rows, so re-arm step 1.
          if (res.status === 409) {
            state.downloaded = false;
            state.token = null;
            setBackupStatus(kind, 'The orders changed since the backup — download a fresh backup to continue.', 'error');
            const backupBtn = $id(def.backupBtnId);
            if (backupBtn) { backupBtn.disabled = false; backupBtn.textContent = 'Step 1 — Download backup'; }
          }
          return;
        }
        const cleared = Number(data.cleared || 0);
        closeDeleteFlow(kind);
        if (kind === 'single') {
          const label = String(data.orderNumber || '').trim();
          closeOrderDrawer();
          showAdminToast(label
            ? `Deleted cancelled order ${label}. No stock was changed.`
            : 'Deleted the cancelled order. No stock was changed.', 'success');
          refreshAfterDeletion({ reloadOrders: true });
        } else {
          // The cached page is dropped so empty states and tab counts are the
          // server's truth, then everything is refetched.
          allOrders = [];
          orderTotal = 0;
          orderOffset = 0;
          orderHasMore = false;
          orderStatusCounts = {};
          const list = $id('ordersList');
          if (list) list.innerHTML = '<div class="empty-state">Orders deleted. Loading the current list…</div>';
          const statusEl = $id('orderPageStatus');
          if (statusEl) statusEl.textContent = '';
          closeOrderDrawer();
          showAdminToast(deletionMessage(cleared, Number(data.restoredLines || 0), Number(data.restoredOrders || 0)), 'success');
          refreshAfterDeletion({ reloadOrders: true });
        }
      } catch (e) {
        if (errorEl) errorEl.textContent = 'Connection error. Nothing was guaranteed to be deleted — check the list before retrying.';
      } finally {
        deleteFlowBusy = false;
        if (submit) {
          submit.textContent = kind === 'single' ? 'Delete order' : kind === 'cancelled' ? 'Delete cancelled orders' : 'Delete all orders';
        }
        syncDeleteSubmit(kind);
      }
    }

    // ================================================================
    // HOMEPAGE CATEGORY CARDS
    // ================================================================
    // The cards in the home page strip: add one, edit its name / description
    // / link, replace or reset its photo, remove it, and restore a removed
    // built-in. The server owns every validation rule; the panel mirrors the
    // { cards, removed } state back into the grid. Removing a built-in is
    // reversible (it appears under "Removed cards"); deleting a custom card
    // is for good, photo included — so only custom cards get the harsh wording.
    let categoryCardsBusy = false;
    let categoryCardsState = { cards: [], removed: [] };

    function showCardError(message) {
      const el = document.getElementById('cardPhotoError');
      if (!el) return;
      el.textContent = message || '';
      el.classList.toggle('show', Boolean(message));
    }

    function showCardToast(message) {
      const el = document.getElementById('cardPhotoToast');
      if (!el) return;
      el.textContent = message || '';
      el.classList.toggle('show', Boolean(message));
      if (message) setTimeout(() => { el.classList.remove('show'); }, 4000);
    }

    // Single entry point for every { cards, removed } payload (GET, and the
    // body of each mutation response), so the grid, the removed list and the
    // count can never disagree with the server.
    function applyCategoryCardState(state) {
      // Older responses were a bare array; tolerate that shape defensively.
      if (Array.isArray(state)) state = { cards: state, removed: [] };
      if (!state || !Array.isArray(state.cards)) return;
      categoryCardsState = {
        cards: state.cards,
        removed: Array.isArray(state.removed) ? state.removed : []
      };
      renderCategoryCards(categoryCardsState.cards);
      renderRemovedCards(categoryCardsState.removed);
      const count = document.getElementById('cardCount');
      if (count) {
        count.textContent = categoryCardsState.cards.length
          + (categoryCardsState.cards.length === 1 ? ' card' : ' cards')
          + ' on the home page';
      }
    }

    function renderCategoryCards(cards) {
      const grid = document.getElementById('cardPhotoGrid');
      if (!grid) return;
      grid.innerHTML = '';
      cards.forEach(card => {
        const custom = card.builtIn === false; // a card added from the panel
        const wrap = document.createElement('div');
        wrap.className = 'card-photo';
        wrap.dataset.cardId = card.id;

        const frame = document.createElement('div');
        frame.className = 'card-photo-frame';
        const img = document.createElement('img');
        img.src = card.image;
        img.alt = card.alt || card.label;
        img.loading = 'lazy';
        img.width = 600;
        img.height = 600;
        frame.appendChild(img);
        if (card.isCustom) {
          const badge = document.createElement('span');
          badge.className = 'card-photo-badge';
          badge.textContent = 'Custom photo';
          frame.appendChild(badge);
        }

        const body = document.createElement('div');
        body.className = 'card-photo-body';
        const name = document.createElement('div');
        name.className = 'card-photo-name';
        name.textContent = card.label;
        const desc = document.createElement('div');
        desc.className = 'card-photo-desc';
        desc.textContent = card.desc || '';
        const link = document.createElement('div');
        link.className = 'card-photo-link';
        link.textContent = card.href || '';
        const status = document.createElement('div');
        status.className = 'card-photo-status';
        status.textContent = '';
        const actions = document.createElement('div');
        actions.className = 'card-photo-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'card-photo-edit';
        editBtn.textContent = 'Edit text';
        editBtn.dataset.action = 'edit-card';
        editBtn.dataset.cardId = card.id;

        const uploadBtn = document.createElement('button');
        uploadBtn.type = 'button';
        uploadBtn.className = 'card-photo-upload';
        uploadBtn.textContent = card.isCustom ? 'Replace photo' : 'Change photo';
        uploadBtn.dataset.action = 'pick-card-photo';
        uploadBtn.dataset.cardId = card.id;

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'card-photo-reset';
        // Built-ins fall back to their bundled photo; custom cards fall back
        // to the neutral placeholder.
        resetBtn.textContent = custom ? 'Remove photo' : 'Reset to default';
        resetBtn.dataset.action = 'reset-card-photo';
        resetBtn.dataset.cardId = card.id;
        // Nothing to reset while the default photo is in use.
        resetBtn.hidden = !card.isCustom;
        if (!card.isCustom) resetBtn.disabled = true;

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'card-photo-remove';
        removeBtn.textContent = custom ? 'Delete' : 'Remove';
        removeBtn.title = custom
          ? 'Delete this card and its uploaded photo for good'
          : 'Take this card off the home page — you can restore it later';
        removeBtn.dataset.action = 'remove-card';
        removeBtn.dataset.cardId = card.id;

        actions.appendChild(editBtn);
        actions.appendChild(uploadBtn);
        actions.appendChild(resetBtn);
        actions.appendChild(removeBtn);
        body.appendChild(name);
        body.appendChild(desc);
        body.appendChild(link);
        body.appendChild(status);
        body.appendChild(actions);
        wrap.appendChild(frame);
        wrap.appendChild(body);
        grid.appendChild(wrap);
      });
    }

    function renderRemovedCards(removed) {
      const section = document.getElementById('removedCardsSection');
      const list = document.getElementById('removedCardsList');
      if (!section || !list) return;
      list.innerHTML = '';
      const items = Array.isArray(removed) ? removed : [];
      section.hidden = items.length === 0;
      items.forEach(card => {
        const row = document.createElement('div');
        row.className = 'removed-card';
        const thumb = document.createElement('img');
        thumb.src = card.image;
        thumb.alt = '';
        thumb.loading = 'lazy';
        thumb.width = 44;
        thumb.height = 44;
        const info = document.createElement('div');
        info.className = 'removed-card-info';
        const name = document.createElement('span');
        name.className = 'removed-card-name';
        name.textContent = card.label;
        const restore = document.createElement('button');
        restore.type = 'button';
        restore.className = 'removed-card-restore';
        restore.textContent = 'Restore';
        restore.dataset.action = 'restore-card';
        restore.dataset.cardId = card.id;
        info.appendChild(name);
        row.appendChild(thumb);
        row.appendChild(info);
        row.appendChild(restore);
        list.appendChild(row);
      });
    }

    function setCardBusy(disabled) {
      categoryCardsBusy = disabled;
      document.querySelectorAll('#tab-homepage button, #cardEditModal button').forEach(btn => { btn.disabled = disabled; });
    }

    // Per-card feedback: the status line carries a spinner and the frame dims,
    // because a photo upload/compress cycle can take several seconds.
    function setCardStatus(cardId, html, busy) {
      const grid = document.getElementById('cardPhotoGrid');
      if (!grid) return;
      const btn = grid.querySelector('button[data-card-id="' + cardId + '"]');
      const card = btn && btn.closest ? btn.closest('.card-photo') : null;
      if (!card) return;
      const status = card.querySelector('.card-photo-status');
      if (status) status.innerHTML = html || '';
      const frame = card.querySelector('.card-photo-frame');
      if (frame) frame.classList.toggle('busy', !!busy);
    }

    async function loadCategoryCards() {
      const grid = document.getElementById('cardPhotoGrid');
      if (!grid) return;
      if (!grid.querySelector('.card-photo')) {
        setListLoading(grid, '<div class="skeleton skel-photo" aria-hidden="true"></div>'.repeat(3));
      }
      try {
        const res = await fetch('/api/admin/category-cards?_=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) throw new Error('Could not load the home page cards.');
        const data = await res.json();
        showCardError('');
        applyCategoryCardState(data);
      } catch (err) {
        showCardError(err.message || 'Could not load the home page cards.');
      } finally {
        clearListBusy(grid);
      }
    }

    async function uploadCategoryCardPhoto(cardId, file) {
      if (!file || categoryCardsBusy) return;
      showCardError('');
      setCardBusy(true);
      setCardStatus(cardId, SPINNER_HTML + ' Compressing & uploading…', true);
      try {
        let uploadBlob = file;
        let uploadName = file.name || 'category-card.webp';
        if (file.type && file.type.startsWith('image/') && file.type !== 'image/gif') {
          try {
            const compressed = await compressToWebP(file, 1200, 0.85);
            if (compressed && compressed.blob && compressed.blob.size < file.size) {
              uploadBlob = compressed.blob;
              uploadName = 'category-card.webp';
            }
          } catch (e) { /* fall back to raw file; server compresses with sharp */ }
        }
        const body = new FormData();
        body.append('image', uploadBlob, uploadName);
        const res = await fetch('/api/admin/category-cards/' + encodeURIComponent(cardId) + '/image', {
          method: 'POST',
          body
        });
        if (!res.ok) {
          let msg = 'Upload failed. Please try another photo.';
          try { const d = await res.json(); if (d.error) msg = d.error; } catch (e) {}
          throw new Error(msg);
        }
        const data = await res.json();
        applyCategoryCardState(data);
        showCardToast('Photo updated — it is live in the shop now.');
      } catch (err) {
        showCardError(err.message || 'Upload failed. Please try another photo.');
      } finally {
        setCardStatus(cardId, '', false);
        setCardBusy(false);
      }
    }

    async function resetCategoryCardPhoto(cardId) {
      if (categoryCardsBusy) return;
      showCardError('');
      const card = (categoryCardsState.cards || []).find(c => c.id === cardId);
      setCardBusy(true);
      setCardStatus(cardId, SPINNER_HTML + ' Resetting…', true);
      try {
        const res = await fetch('/api/admin/category-cards/' + encodeURIComponent(cardId) + '/image', { method: 'DELETE' });
        if (!res.ok) {
          let msg = 'Could not reset that photo.';
          try { const d = await res.json(); if (d.error) msg = d.error; } catch (e) {}
          throw new Error(msg);
        }
        const data = await res.json();
        applyCategoryCardState(data);
        showCardToast(card && card.builtIn === false
          ? 'Photo removed — the card shows its placeholder until you upload one.'
          : 'Reset to the original photo.');
      } catch (err) {
        showCardError(err.message || 'Could not reset that photo.');
      } finally {
        setCardStatus(cardId, '', false);
        setCardBusy(false);
      }
    }

    // One hidden input is reused for every card. The file input carries the
    // card id it was opened for, so a click can never upload to the wrong card.
    function pickCategoryCardPhoto(cardId) {
      if (categoryCardsBusy) return;
      let input = document.getElementById('cardPhotoInput');
      if (!input) {
        input = document.createElement('input');
        input.type = 'file';
        input.id = 'cardPhotoInput';
        input.accept = 'image/jpeg,image/png,image/gif,image/webp';
        input.style.display = 'none';
        input.addEventListener('change', () => {
          const target = input.dataset.cardId;
          const file = input.files && input.files[0];
          input.value = '';
          if (target && file) uploadCategoryCardPhoto(target, file);
        });
        document.body.appendChild(input);
      }
      input.dataset.cardId = cardId;
      input.click();
    }

    // ---- Add / edit card (name, description, link) ----

    // Client-side mirror of the server's link rule, so an obvious mistake is
    // caught before the round trip; the server remains the authority.
    function cardHrefLooksValid(value) {
      const t = String(value == null ? '' : value).trim();
      if (!t) return true; // empty → the server applies the default link
      if (/^https:\/\//i.test(t)) return true;
      return t.startsWith('/') && !t.startsWith('//') && !/[\s"'<>`\\]/.test(t);
    }

    function setCardEditError(message) {
      const el = document.getElementById('cardEditError');
      if (!el) return;
      el.textContent = message || '';
      el.style.display = message ? 'block' : 'none';
    }

    function openCardEditModal(cardId) {
      const modal = document.getElementById('cardEditModal');
      if (!modal) return;
      const card = cardId ? (categoryCardsState.cards || []).find(c => c.id === cardId) : null;
      if (cardId && !card) return;
      modal.dataset.editId = card ? card.id : '';
      document.getElementById('cardEditTitle').textContent = card ? 'Edit card' : 'Add card';
      const saveBtn = document.getElementById('cardEditSave');
      if (saveBtn) saveBtn.textContent = card ? 'Save changes' : 'Add card';
      document.getElementById('cardEditLabel').value = card ? (card.label || '') : '';
      document.getElementById('cardEditDesc').value = card ? (card.desc || '') : '';
      document.getElementById('cardEditHref').value = card ? (card.href || '') : '';
      // A photo is chosen when creating the card; existing cards use the
      // dedicated "Change photo" button instead.
      document.getElementById('cardEditPhotoRow').hidden = Boolean(card);
      const photoInput = document.getElementById('cardEditPhoto');
      if (photoInput) photoInput.value = '';
      setCardEditError('');
      modal._previousFocus = document.activeElement;
      modal.hidden = false;
      const firstField = document.getElementById('cardEditLabel');
      if (firstField) firstField.focus();
    }

    function closeCardEditModal() {
      const modal = document.getElementById('cardEditModal');
      if (!modal || modal.hidden) return;
      modal.hidden = true;
      const back = modal._previousFocus;
      modal._previousFocus = null;
      if (back && typeof back.focus === 'function') back.focus();
    }

    async function submitCardEdit(e) {
      if (e && e.preventDefault) e.preventDefault();
      if (categoryCardsBusy) return;
      const modal = document.getElementById('cardEditModal');
      if (!modal || modal.hidden) return;
      setCardEditError('');
      const label = (document.getElementById('cardEditLabel').value || '').trim();
      const desc = (document.getElementById('cardEditDesc').value || '').trim();
      const href = (document.getElementById('cardEditHref').value || '').trim();
      if (!label) { setCardEditError('Give the card a name.'); return; }
      if (label.length > 40) { setCardEditError('Keep the name to 40 characters or fewer.'); return; }
      if (desc.length > 90) { setCardEditError('Keep the description to 90 characters or fewer.'); return; }
      if (!cardHrefLooksValid(href)) {
        setCardEditError('The link must be an internal path like /collection/anime or a full https:// URL.');
        return;
      }
      const editingId = modal.dataset.editId || '';
      const photoInput = document.getElementById('cardEditPhoto');
      const photoFile = !editingId && photoInput && photoInput.files ? photoInput.files[0] : null;
      categoryCardsBusy = true;
      setCardBusy(true);
      const saveBtn = document.getElementById('cardEditSave');
      if (saveBtn) saveBtn.textContent = editingId ? 'Saving…' : 'Adding…';
      try {
        if (editingId) {
          const res = await fetch('/api/admin/category-cards/' + encodeURIComponent(editingId), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label, desc, href: href || undefined })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Could not save that card.');
          applyCategoryCardState(data);
          closeCardEditModal();
          showCardToast('Card updated — it goes live within about a minute.');
        } else {
          const res = await fetch('/api/admin/category-cards', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ label, desc, href: href || undefined })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Could not add that card.');
          applyCategoryCardState(data);
          closeCardEditModal();
          // Release the flag first: the upload path manages its own busy state.
          categoryCardsBusy = false;
          setCardBusy(false);
          if (photoFile && data.card && data.card.id) {
            await uploadCategoryCardPhoto(data.card.id, photoFile);
          } else {
            showCardToast('Card added — it goes live within about a minute. Use "Change photo" to add one.');
          }
        }
      } catch (err) {
        const message = err.message || 'Something went wrong. Please try again.';
        if (modal && !modal.hidden) setCardEditError(message);
        else showCardError(message);
      } finally {
        categoryCardsBusy = false;
        setCardBusy(false);
        if (saveBtn) saveBtn.textContent = editingId ? 'Save changes' : 'Add card';
      }
    }

    // ---- Remove / restore ----

    function openCardDeleteFlow(cardId) {
      const card = (categoryCardsState.cards || []).find(c => c.id === cardId);
      if (!card) return;
      const custom = card.builtIn === false;
      // The shared in-page confirmation — no browser confirm() anywhere.
      askAdminConfirm(
        custom
          ? 'Delete "' + card.label + '"? The card and its uploaded photo will be removed for good. This cannot be undone.'
          : 'Remove "' + card.label + '" from the home page? You can restore it from the Removed cards section at any time.',
        () => removeCardConfirmed(card.id, custom),
        custom ? 'Delete card' : 'Remove card'
      );
    }

    async function removeCardConfirmed(cardId, custom) {
      try {
        const res = await fetch('/api/admin/category-cards/' + encodeURIComponent(cardId), { method: 'DELETE' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not remove that card.');
        applyCategoryCardState(data);
        showCardToast(custom ? 'Card deleted.' : 'Card removed — restore it any time from Removed cards.');
      } catch (err) {
        showCardError(err.message || 'Could not remove that card.');
      }
    }

    async function restoreCard(cardId) {
      if (categoryCardsBusy) return;
      showCardError('');
      setCardBusy(true);
      try {
        const res = await fetch('/api/admin/category-cards/' + encodeURIComponent(cardId) + '/restore', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not restore that card.');
        applyCategoryCardState(data);
        showCardToast('Card restored to the home page.');
      } catch (err) {
        showCardError(err.message || 'Could not restore that card.');
      } finally {
        setCardBusy(false);
      }
    }

    // Keep keyboard focus within the card dialog; Escape closes it and
    // returns focus to the button that opened it.
    document.addEventListener('keydown', e => {
      const modal = document.getElementById('cardEditModal');
      if (!modal || modal.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); closeCardEditModal(); return; }
      if (e.key !== 'Tab') return;
      const focusable = [...modal.querySelectorAll('button, input')].filter(el => !el.disabled && !el.closest('[hidden]'));
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    });

    // ================================================================
    // INIT
    // ================================================================
    setupQuickUpload();
    setupFormFrontUpload();
    setupFormBackUpload();
    setupFormExtraUpload();
    checkAuth();

    // Keep keyboard focus within the password dialog; Escape restores focus.
    document.addEventListener('keydown', e => {
      const modal = document.getElementById('changePwModal');
      if (modal.style.display !== 'flex') return;
      if (e.key === 'Escape') { e.preventDefault(); closeChangePasswordModal(); return; }
      if (e.key !== 'Tab') return;
      const focusable = [...modal.querySelectorAll('button, input')];
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    });

    // ================================================================
    // FE-H2: DELEGATED EVENTS — no inline handlers anywhere.
    // Clickables carry data-action="name" (+ data-* params); selects and
    // checkboxes carry data-change, text filters data-input, the product
    // form data-form, and the stock-edit box data-keys. Document-level
    // listeners route via closest(), so the innermost match wins. IDs are
    // Number()ed on the way in: several callees compare with === against
    // the numeric ids parsed from JSON. data-change and data-input stay
    // strictly separate because checkboxes fire both events.
    // ================================================================
    const ADMIN_ACTIONS = {
      'login': () => handleLogin(),
      'request-pw-reset': () => showResetView(),
      'show-login': () => showLoginView(),
      'section': (el) => switchSection(el.dataset.section),
      'open-clear-orders': () => openClearOrdersModal(),
      'close-clear-orders': () => closeDeleteFlow('all'),
      'confirm-clear-orders': () => confirmDeleteFlow('all'),
      'prepare-order-backup': (el) => prepareOrderBackup(el.dataset.scope === 'cancelled' ? 'cancelled' : el.dataset.scope === 'single' ? 'single' : 'all', el),
      'open-delete-cancelled': () => openDeleteCancelledModal(),
      'close-delete-cancelled': () => closeDeleteFlow('cancelled'),
      'confirm-delete-cancelled': () => confirmDeleteFlow('cancelled'),
      'open-delete-order': (el) => openDeleteOrderModal(Number(el.dataset.id)),
      'close-delete-order': () => closeDeleteFlow('single'),
      'confirm-delete-order': () => confirmDeleteFlow('single'),
      'open-pw-modal': () => openChangePasswordModal(),
      'close-pw-modal': () => closeChangePasswordModal(),
      'change-pw': () => handleChangePassword(),
      'logout': () => handleLogout(),
      'theme': () => toggleTheme(),
      'clear-images': () => clearImageSelection(),
      'quick-upload': () => handleQuickUpload(),
      'pick-card-photo': (el) => pickCategoryCardPhoto(el.dataset.cardId),
      'reset-card-photo': (el) => resetCategoryCardPhoto(el.dataset.cardId),
      'add-card': () => openCardEditModal(null),
      'edit-card': (el) => openCardEditModal(el.dataset.cardId),
      'remove-card': (el) => openCardDeleteFlow(el.dataset.cardId),
      'restore-card': (el) => restoreCard(el.dataset.cardId),
      'close-card-modal': () => closeCardEditModal(),
      'clear-product-filters': () => clearProductFilters(),
      'delete-selected': () => deleteSelectedProducts(),
      'front-input': () => document.getElementById('frontInput').click(),
      'reset-form': () => resetForm(),
      'order-sort': () => toggleOrderSort(),
      'order-tab': (el) => setOrderTab(el.dataset.status),
      'close-order-drawer': () => closeOrderDrawer(),
      'export-csv': () => exportOrdersCsv(),
      'load-more-orders': () => loadOrders({ append: true }),
      'advance-order': (el) => updateOrderStatus(Number(el.dataset.id), el.dataset.status),
      'open-order': (el) => openOrderDrawer(Number(el.dataset.id)),
      'toast-action': (el) => runToastAction(el.dataset.token),
      'dismiss-toast': (el) => dismissAdminToast(el.dataset.token),
      'cancel-order-confirm': () => closeOrderConfirm(),
      'accept-order-confirm': () => acceptOrderConfirm(),
      'review-filter': (el) => setReviewFilter(el.dataset.value),
      'pnl-period': (el) => setPnlPeriod(el.dataset.value),
      'load-products': () => loadProducts(),
      'load-orders': () => loadOrders(),
      'toggle-stock': (el) => toggleStock(Number(el.dataset.id)),
      'start-stock-edit': (el) => startStockEdit(Number(el.dataset.id), el),
      'save-stock': (el) => saveStockEdit(Number(el.dataset.id)),
      'cancel-stock': (el) => cancelStockEdit(Number(el.dataset.id)),
      'edit-product': (el) => editProduct(Number(el.dataset.id)),
      'delete-product': (el) => deleteProduct(Number(el.dataset.id)),
      'verify-payment': (el) => verifyPayment(Number(el.dataset.id), el.dataset.value),
      'cod-confirm': (el) => codConfirm(Number(el.dataset.id), el.dataset.value),
      'status-dropdown': (el) => toggleStatusDropdown(el),
      'order-status': (el) => updateOrderStatus(Number(el.dataset.id), el.dataset.status),
      'review-status': (el) => setReviewStatus(Number(el.dataset.id), el.dataset.status),
      'delete-review': (el) => deleteReview(Number(el.dataset.id)),
      'add-color-option': () => addColorOption(),
      'move-color': (el) => moveColorOption(Number(el.dataset.idx), Number(el.dataset.dir)),
      'remove-color': (el) => removeColorOption(Number(el.dataset.idx)),
      'add-design-option': () => addDesignOption(),
      'move-design': (el) => moveDesignOption(Number(el.dataset.idx), Number(el.dataset.dir)),
      'remove-design': (el) => removeDesignOption(Number(el.dataset.idx)),
      'add-custom-field': () => addCustomFieldOption(),
      'move-custom-field': (el) => moveCustomFieldOption(Number(el.dataset.idx), Number(el.dataset.dir)),
      'remove-custom-field': (el) => removeCustomFieldOption(Number(el.dataset.idx)),
      'opt-clear-img': (el) => clearOptionImage(el),
      'opt-remove-extra': (el) => removeOptionExtraImage(el),
      'clear-design-combo': (el) => clearDesignComboOverride(Number(el.dataset.idx), el.dataset.comboColor),
    };
    // Actions that hit the network get an in-button spinner for their
    // duration; the promise the handler returns clears it.
    const ASYNC_ACTIONS = new Set([
      'load-products', 'load-orders', 'toggle-stock', 'delete-product',
      'review-status', 'delete-review', 'delete-selected', 'export-csv'
    ]);
    document.addEventListener('click', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const hit = e.target.closest('[data-action]');
      if (!hit) return;
      const fn = ADMIN_ACTIONS[hit.dataset.action];
      if (!fn) return;
      if (hit.tagName === 'A') e.preventDefault();
      if (ASYNC_ACTIONS.has(hit.dataset.action) && hit.tagName === 'BUTTON') {
        busyButton(hit, true);
        Promise.resolve(fn(hit, e)).then(
          () => busyButton(hit, false),
          () => busyButton(hit, false)
        );
        return;
      }
      fn(hit, e);
    });
    const ADMIN_CHANGES = {
      'section-select': (el) => switchSection(el.value),
      'filter-products': () => filterProducts(),
      'filter-orders': () => loadOrders(),
      'select-visible': (el) => toggleSelectVisibleProducts(el.checked),
      'product-select': (el) => toggleProductSelection(Number(el.dataset.id), el.checked),
      'review-setting': (el) => saveAdminReviewSetting(el),
    };
    document.addEventListener('change', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const hit = e.target.closest('[data-change]');
      if (!hit) return;
      const fn = ADMIN_CHANGES[hit.dataset.change];
      if (fn) fn(hit, e);
    });
    const ADMIN_INPUTS = {
      'filter-products': () => filterProducts(),
      'filter-orders': () => onOrderSearchInput(),
      'clear-orders-phrase': () => onDeletePhraseInput('all'),
      'delete-cancelled-phrase': () => onDeletePhraseInput('cancelled'),
      'delete-order-phrase': () => onDeletePhraseInput('single'),
    };
    document.addEventListener('input', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const hit = e.target.closest('[data-input]');
      if (!hit) return;
      const fn = ADMIN_INPUTS[hit.dataset.input];
      if (fn) fn(hit, e);
    });
    const ADMIN_FORMS = {
      'save-product': handleSaveProduct,
      'admin-login': (e) => { e.preventDefault(); handleLogin(); },
      'admin-reset-request': submitPasswordResetRequest,
      'create-admin': handleCreateAdmin,
      'card-edit': (e) => submitCardEdit(e),
    };
    document.addEventListener('submit', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const form = e.target.closest('[data-form]');
      if (!form) return;
      const handler = ADMIN_FORMS[form.dataset.form];
      if (handler) handler(e);
    });
    document.addEventListener('keydown', (e) => {
      const t = e.target;
      // Escape closes the top-most order overlay first: in-page confirm, then
      // the status dropdown, returning focus to its trigger. It must work even
      // when the event is dispatched on the document itself.
      if (e.key === 'Escape') {
        const singleModal = document.getElementById('deleteOrderModal');
        if (singleModal && !singleModal.hidden) { e.preventDefault(); closeDeleteFlow('single'); return; }
        const cancelledModal = document.getElementById('deleteCancelledModal');
        if (cancelledModal && !cancelledModal.hidden) { e.preventDefault(); closeDeleteFlow('cancelled'); return; }
        const clearModal = document.getElementById('clearOrdersModal');
        if (clearModal && !clearModal.hidden) { e.preventDefault(); closeDeleteFlow('all'); return; }
        const modal = document.getElementById('orderConfirmModal');
        if (modal && !modal.hidden) { e.preventDefault(); closeOrderConfirm(); return; }
        const drawer = document.getElementById('orderDrawer');
        if (drawer && !drawer.hidden) { e.preventDefault(); closeOrderDrawer(); return; }
        const open = document.querySelector('.status-dropdown-menu.open');
        if (open) {
          e.preventDefault();
          const trigger = open.parentElement.querySelector('.status-dropdown-btn');
          closeAllStatusDropdowns(true);
          if (trigger) trigger.focus();
          return;
        }
      }
      // Keep Tab inside an open deletion modal (it sits above the drawer).
      if (e.key === 'Tab') {
        const openDelete = ['deleteOrderModal', 'deleteCancelledModal', 'clearOrdersModal']
          .map(id => document.getElementById(id)).find(m => m && !m.hidden);
        if (openDelete) {
          const focusables = [...openDelete.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
            .filter(el => !el.disabled && el.offsetParent !== null);
          if (focusables.length) {
            const first = focusables[0], last = focusables[focusables.length - 1];
            if (e.shiftKey && (document.activeElement === first || !openDelete.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (document.activeElement === last || !openDelete.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
          }
          return;
        }
      }
      // Keep Tab inside the open order drawer.
      const drawer = document.getElementById('orderDrawer');
      const confirm = document.getElementById('orderConfirmModal');
      if (e.key === 'Tab' && drawer && !drawer.hidden && confirm && confirm.hidden) {
        const focusables = [...drawer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter(el => !el.disabled && el.offsetParent !== null);
        if (focusables.length) {
          const first = focusables[0], last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
        }
      }
      if (!t || typeof t.closest !== 'function') return;
      const hit = t.closest('[data-keys]');
      if (!hit) return;
      if (hit.dataset.keys === 'stock-edit') {
        const id = Number(hit.dataset.id);
        if (e.key === 'Enter') saveStockEdit(id);
        else if (e.key === 'Escape') cancelStockEdit(id);
      } else if (hit.dataset.keys === 'order-row' && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openOrderDrawer(Number(hit.dataset.orderId));
      }
    });

    // (Change-password Enter submit is bound in openChangePasswordModal() —
    // the modal markup lives after this script, so it doesn't exist yet here.)
  