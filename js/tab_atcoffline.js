/**
 * tab_atcoffline.js - Tab KPI SC: Kiểm Soát ATC OFFLINE (Miền Nam & Miền Bắc)
 * Nguồn: Google Spreadsheet 1WmQSLxdG8JU72ndQdPj7bjkI21xxorUco6gmSKYzfFs
 *   - Sheet 'Mien Nam' (gid=431290534)
 *   - Sheet 'Mien Bac' (gid=35590618)
 */

const ATC_OFFLINE_SPREADSHEET_ID = '1WmQSLxdG8JU72ndQdPj7bjkI21xxorUco6gmSKYzfFs';
const ATC_OFFLINE_RANGES = [
  "'Mien Nam'!A1:Z",
  "'Mien Bac'!A1:Z"
];

let ATC_OFFLINE_STATE = {
  nam: [],
  bac: [],
  savedAt: 0,
  timeStr: '',
  source: 'none'
};

const ATC_OFFLINE_UI = {
  region: 'all', // 'all' | 'nam' | 'bac'
  month: 'all',  // 'all' | 'YYYY-MM'
  status: 'all', // 'all' | 'dat' | 'khongdat' | 'pending'
  query: '',
  selectedStaff: { nam: '', bac: '' },
  staffSort: {
    nam: { k: 'datPct', dir: -1 },
    bac: { k: 'datPct', dir: -1 }
  },
  detailSort: {
    nam: { k: 'checkinTime', dir: -1 },
    bac: { k: 'checkinTime', dir: -1 }
  }
};

let _isFetchingAtcOffline = false;
let _atcOfflinePromise = null;

/**
 * Chuẩn hóa giá trị TRUE/FALSE từ Google Sheets
 */
function _parseAtcBool(val) {
  if (val === true) return true;
  if (val === false || val == null) return false;
  const s = String(val).trim().toUpperCase();
  return s === 'TRUE' || s === '1' || s === 'X' || s === 'CÓ' || s === 'YES' || s === 'ĐẠT';
}

/**
 * Tách tháng check-in chuẩn YYYY-MM từ chuỗi thời gian check-in
 */
function _extractAtcCheckinMonth(rawStr) {
  if (!rawStr) return '';
  const s = String(rawStr).trim();
  // YYYY-MM-DD hoặc YYYY/MM/DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/]\d{1,2}/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}`;
  }
  // DD/MM/YYYY hoặc DD-MM-YYYY
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (m) {
    return `${m[3]}-${m[2].padStart(2, '0')}`;
  }
  return '';
}

/**
 * Định dạng nhãn tháng YYYY-MM -> Tháng MM/YYYY
 */
function _formatAtcMonthLabel(ym) {
  if (!ym || ym === 'all') return 'Tất cả tháng';
  const parts = ym.split('-');
  if (parts.length === 2) {
    return `Tháng ${parseInt(parts[1], 10)}/${parts[0]}`;
  }
  return ym;
}

/**
 * Ánh xạ cột động theo từng sheet ('Mien Nam' & 'Mien Bac' có bố cục cột khác nhau)
 * Trả về danh sách record thống nhất 7 trường chuẩn:
 *   Retailer id | Tên nhân sự | Thời gian check-in | Đạt | Không đạt | Lý do không đạt | Ngày Kiểm Soát
 */
function normalizeAtcOfflineSheet(rawRows, regionKey) {
  if (!Array.isArray(rawRows) || rawRows.length < 2) return [];

  const header = rawRows[0] || [];
  // Fallback index theo cấu trúc đã kiểm tra của từng sheet
  const defaults = regionKey === 'nam'
    ? { retailerId: 0, staffName: 17, checkinTime: 4, dat: 20, khongDat: 21, lyDo: 22, ngayKiemSoat: 23 }
    : { retailerId: 1, staffName: 2, checkinTime: 3, dat: 4, khongDat: 5, lyDo: 6, ngayKiemSoat: 7 };

  const cols = {
    retailerId: -1,
    staffName: -1,
    checkinTime: -1,
    dat: -1,
    khongDat: -1,
    lyDo: -1,
    ngayKiemSoat: -1
  };

  for (let c = 0; c < header.length; c++) {
    const h = String(header[c] || '').trim().toLowerCase();
    if (!h) continue;
    if (cols.retailerId < 0 && (h === 'retailer id' || h === 'retailer_id' || h.includes('retailer id'))) {
      cols.retailerId = c;
    } else if (cols.staffName < 0 && (h.includes('tên nhân sự') || h.includes('ten nhan su') || h === 'người xử lý' || h.includes('người xử lý'))) {
      cols.staffName = c;
    } else if (cols.checkinTime < 0 && (h.includes('thời gian check-in') || h.includes('thời gian checkin') || h.includes('checkin'))) {
      cols.checkinTime = c;
    } else if (cols.khongDat < 0 && (h === 'không đạt' || h === 'khong dat' || h.includes('không đạt'))) {
      cols.khongDat = c;
    } else if (cols.dat < 0 && (h === 'đạt' || h === 'dat' || (h.includes('đạt') && !h.includes('không') && !h.includes('lý do')))) {
      cols.dat = c;
    } else if (cols.lyDo < 0 && (h.includes('lý do không đạt') || h.includes('ly do'))) {
      cols.lyDo = c;
    } else if (cols.ngayKiemSoat < 0 && (h.includes('ngày kiểm soát') || h.includes('ngay kiem soat'))) {
      cols.ngayKiemSoat = c;
    }
  }

  Object.keys(defaults).forEach(k => {
    if (cols[k] < 0) cols[k] = defaults[k];
  });

  const records = [];
  for (let r = 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || !row.length) continue;

    const retailerId = String(row[cols.retailerId] != null ? row[cols.retailerId] : '').trim();
    const staffName = String(row[cols.staffName] != null ? row[cols.staffName] : '').trim();
    // Bỏ qua dòng trống chỉ chứa STT hoặc checkbox FALSE/FALSE
    if (!retailerId && !staffName) continue;

    const checkinTime = String(row[cols.checkinTime] != null ? row[cols.checkinTime] : '').trim();
    const dat = _parseAtcBool(row[cols.dat]);
    const khongDat = _parseAtcBool(row[cols.khongDat]);
    const lyDo = String(row[cols.lyDo] != null ? row[cols.lyDo] : '').trim();
    const ngayKiemSoat = String(row[cols.ngayKiemSoat] != null ? row[cols.ngayKiemSoat] : '').trim();

    records.push({
      region: regionKey,
      retailerId,
      staffName: staffName || '(Chưa rõ nhân sự)',
      checkinTime,
      checkinMonth: _extractAtcCheckinMonth(checkinTime),
      dat,
      khongDat,
      lyDo,
      ngayKiemSoat
    });
  }

  return records;
}

/**
 * Tải trực tiếp 2 sheet Mien Nam & Mien Bac qua Google Sheets API Service Account
 */
async function fetchAtcOfflineFromGoogleSheets(isRetry = false) {
  if (typeof getGoogleServiceAccountToken !== 'function') {
    throw new Error('Thiếu google_sheets_service.js để lấy Google API token.');
  }
  const token = await getGoogleServiceAccountToken(isRetry);

  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${ATC_OFFLINE_SPREADSHEET_ID}/values:batchGet`);
  ATC_OFFLINE_RANGES.forEach(r => url.searchParams.append('ranges', r));

  const res = await fetch(url.toString(), {
    headers: { 'Authorization': 'Bearer ' + token }
  });

  if (!res.ok) {
    if ((res.status === 401 || res.status === 403) && !isRetry) {
      if (typeof _clearGoogleBotSessionCache === 'function') _clearGoogleBotSessionCache();
      return fetchAtcOfflineFromGoogleSheets(true);
    }
    const errText = await res.text();
    throw new Error(`Google Sheets API lỗi HTTP ${res.status}: ${errText}`);
  }

  return res.json();
}

function _applyAtcOfflineValueRanges(valueRanges, source) {
  const namRows = valueRanges[0]?.values || [];
  const bacRows = valueRanges[1]?.values || [];
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

  ATC_OFFLINE_STATE = {
    nam: normalizeAtcOfflineSheet(namRows, 'nam'),
    bac: normalizeAtcOfflineSheet(bacRows, 'bac'),
    savedAt: Date.now(),
    timeStr,
    source
  };
}

/**
 * Nạp dữ liệu Tab Kiểm Soát ATC OFFLINE (Smart Cache IndexedDB + Snapshot + Live API)
 */
async function loadAtcOffline(forceReload = false, isSilent = false) {
  const btn = $('btnReloadAtcOffline');
  const badge = $('atcOfflineSrcBadge');

  if (btn && !isSilent) {
    btn.disabled = true;
    btn.textContent = '⏳ Đang tải…';
  }
  if (badge && !isSilent) {
    badge.className = 'badge b-load';
    badge.textContent = 'Đang tải…';
  }

  let hasInstantData = false;

  // 1. Nạp nhanh từ IndexedDB cache hoặc snapshot tĩnh
  if (!forceReload) {
    try {
      const db = await openDB();
      const cached = await new Promise(resolve => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(CACHE_KEY_ATC_OFFLINE);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });

      if (cached && (Array.isArray(cached.nam) || Array.isArray(cached.bac))) {
        ATC_OFFLINE_STATE = { ...cached, source: 'cache' };
        hasInstantData = true;
        renderAtcOffline();
        const minsAgo = Math.max(0, Math.floor((Date.now() - (cached.savedAt || 0)) / 60000));
        const timeLabel = minsAgo === 0 ? 'vừa xong' : `${minsAgo} phút trước`;
        if (badge) {
          badge.className = 'badge b-load';
          badge.textContent = `Bộ nhớ đệm (${timeLabel}) · Đang đồng bộ…`;
        }
      }
    } catch (e) {
      console.warn('ATC Offline Cache read error:', e);
    }

    if (!hasInstantData && typeof SNAPSHOT_ATC_OFFLINE !== 'undefined' && Array.isArray(SNAPSHOT_ATC_OFFLINE.valueRanges)) {
      _applyAtcOfflineValueRanges(SNAPSHOT_ATC_OFFLINE.valueRanges, 'snapshot');
      hasInstantData = true;
      renderAtcOffline();
      if (badge) {
        badge.className = 'badge b-load';
        badge.textContent = 'Snapshot · Đang đồng bộ…';
      }
    }
  }

  if (_isFetchingAtcOffline && _atcOfflinePromise) {
    return _atcOfflinePromise;
  }
  _isFetchingAtcOffline = true;

  _atcOfflinePromise = (async () => {
    try {
      const batchData = await fetchAtcOfflineFromGoogleSheets(false);
      if (!batchData || !Array.isArray(batchData.valueRanges) || batchData.valueRanges.length < 2) {
        throw new Error('Dữ liệu Google Sheets Kiểm Soát ATC OFFLINE không hợp lệ.');
      }

      _applyAtcOfflineValueRanges(batchData.valueRanges, 'live');

      try {
        const db = await openDB();
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(ATC_OFFLINE_STATE, CACHE_KEY_ATC_OFFLINE);
      } catch (saveErr) {
        console.warn('ATC Offline Cache write error:', saveErr);
      }

      renderAtcOffline();

      if (badge) {
        badge.className = 'badge b-live';
        badge.textContent = `Google Sheets API (${ATC_OFFLINE_STATE.timeStr})`;
      }

      if (forceReload && !isSilent && typeof showToast === 'function') {
        showToast('Đã cập nhật dữ liệu Kiểm Soát ATC OFFLINE (Miền Nam & Miền Bắc)!', true);
      }
    } catch (err) {
      console.error('Lỗi tải Kiểm Soát ATC OFFLINE:', err);
      if (badge) {
        badge.className = hasInstantData ? 'badge' : 'badge b-err';
        badge.textContent = hasInstantData
          ? `Dữ liệu đệm (${ATC_OFFLINE_STATE.timeStr || 'snapshot'})`
          : 'Lỗi kết nối Sheets';
      }
      if (!hasInstantData && !isSilent && typeof showToast === 'function') {
        showToast('Không thể tải dữ liệu Kiểm Soát ATC OFFLINE: ' + (err.message || 'Lỗi mạng'), false);
      }
    } finally {
      _isFetchingAtcOffline = false;
      _atcOfflinePromise = null;
      if (btn && !isSilent) {
        btn.disabled = false;
        btn.textContent = '⟳ Tải lại Kiểm Soát ATC';
      }
    }
  })();

  return _atcOfflinePromise;
}

/**
 * Thống kê Đạt / Không đạt theo từng nhân sự
 */
function computeAtcStaffStats(records) {
  const map = new Map();
  let totDat = 0;
  let totKhongDat = 0;
  let totPending = 0;

  records.forEach(r => {
    const key = r.staffName || '(Chưa rõ nhân sự)';
    if (!map.has(key)) {
      map.set(key, {
        staffName: key,
        total: 0,
        datCount: 0,
        khongDatCount: 0,
        pendingCount: 0,
        datPct: 0,
        khongDatPct: 0
      });
    }
    const entry = map.get(key);
    entry.total += 1;
    if (r.dat) {
      entry.datCount += 1;
      totDat += 1;
    } else if (r.khongDat) {
      entry.khongDatCount += 1;
      totKhongDat += 1;
    } else {
      entry.pendingCount += 1;
      totPending += 1;
    }
  });

  const staffList = Array.from(map.values()).map(it => ({
    ...it,
    datPct: it.total > 0 ? (it.datCount / it.total) * 100 : 0,
    khongDatPct: it.total > 0 ? (it.khongDatCount / it.total) * 100 : 0
  }));

  const total = records.length;
  return {
    staffList,
    total,
    datCount: totDat,
    khongDatCount: totKhongDat,
    pendingCount: totPending,
    datPct: total > 0 ? (totDat / total) * 100 : 0,
    khongDatPct: total > 0 ? (totKhongDat / total) * 100 : 0
  };
}

/**
 * Lọc danh sách record của 1 miền theo bộ lọc hiện tại
 */
function _getFilteredAtcRecords(regionKey, includeStatusAndStaff = true) {
  const raw = Array.isArray(ATC_OFFLINE_STATE[regionKey]) ? ATC_OFFLINE_STATE[regionKey] : [];
  const q = (ATC_OFFLINE_UI.query || '').trim().toLowerCase();
  const monthFilter = ATC_OFFLINE_UI.month || 'all';
  const statusFilter = ATC_OFFLINE_UI.status || 'all';
  const selectedStaff = (ATC_OFFLINE_UI.selectedStaff && ATC_OFFLINE_UI.selectedStaff[regionKey]) || '';

  return raw.filter(r => {
    if (monthFilter !== 'all' && r.checkinMonth !== monthFilter) return false;
    if (q) {
      const hay = `${r.retailerId} ${r.staffName} ${r.lyDo} ${r.checkinTime} ${r.ngayKiemSoat}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (includeStatusAndStaff) {
      if (selectedStaff && r.staffName !== selectedStaff) return false;
      if (statusFilter === 'dat' && !r.dat) return false;
      if (statusFilter === 'khongdat' && !r.khongDat) return false;
      if (statusFilter === 'pending' && (r.dat || r.khongDat)) return false;
    }
    return true;
  });
}

/**
 * Cập nhật dropdown Tháng Check-in từ dữ liệu cả 2 miền
 */
function _syncAtcOfflineMonthOptions() {
  const sel = $('atcOfflineMonthFilter');
  if (!sel) return;

  const months = new Set();
  ['nam', 'bac'].forEach(rk => {
    (ATC_OFFLINE_STATE[rk] || []).forEach(r => {
      if (r.checkinMonth) months.add(r.checkinMonth);
    });
  });

  const sorted = Array.from(months).sort((a, b) => b.localeCompare(a));
  if (ATC_OFFLINE_UI.month !== 'all' && !months.has(ATC_OFFLINE_UI.month)) {
    ATC_OFFLINE_UI.month = 'all';
  }

  let html = '<option value="all">📅 Tất cả tháng check-in</option>';
  sorted.forEach(ym => {
    html += `<option value="${esc(ym)}">${esc(_formatAtcMonthLabel(ym))}</option>`;
  });
  sel.innerHTML = html;
  sel.value = ATC_OFFLINE_UI.month;
}

function _sortAtcArray(arr, sortCfg) {
  if (!sortCfg || !sortCfg.k) return arr;
  const k = sortCfg.k;
  const dir = sortCfg.dir || -1;
  return [...arr].sort((a, b) => {
    const va = a[k];
    const vb = b[k];
    if (typeof va === 'number' && typeof vb === 'number') {
      return (va - vb) * dir;
    }
    if (typeof va === 'boolean' && typeof vb === 'boolean') {
      return ((va ? 1 : 0) - (vb ? 1 : 0)) * dir;
    }
    return String(va || '').localeCompare(String(vb || ''), 'vi') * dir;
  });
}

/**
 * Render giao diện cho từng miền ('nam' | 'bac')
 */
function renderAtcOfflineRegion(regionKey) {
  const isNam = regionKey === 'nam';
  const cardsEl = $(isNam ? 'atcNamCards' : 'atcBacCards');
  const staffTblEl = $(isNam ? 'atcNamStaffTable' : 'atcBacStaffTable');
  const detailTblEl = $(isNam ? 'atcNamDetailTable' : 'atcBacDetailTable');
  const staffBadgeEl = $(isNam ? 'atcNamStaffBadge' : 'atcBacStaffBadge');
  const detailBadgeEl = $(isNam ? 'atcNamDetailBadge' : 'atcBacDetailBadge');
  const filterChipEl = $(isNam ? 'atcNamStaffFilterChip' : 'atcBacStaffFilterChip');

  // Dữ liệu thống kê nhân sự lọc theo Tháng check-in & ô tìm kiếm
  const baseRecords = _getFilteredAtcRecords(regionKey, false);
  const stats = computeAtcStaffStats(baseRecords);
  const perfectStaffCount = stats.staffList.filter(s => s.total > 0 && s.datCount === s.total).length;

  const K = (label, val, sub, color = '') => `
    <div class="card kpi">
      <div class="l">${label}</div>
      <div class="v" style="${color}">${val}</div>
      <div class="s">${sub}</div>
    </div>`;

  if (cardsEl) {
    const monthTxt = _formatAtcMonthLabel(ATC_OFFLINE_UI.month);
    const pendingNote = stats.pendingCount > 0 ? ` · ${n0(stats.pendingCount)} chưa đánh giá` : '';
    cardsEl.innerHTML =
      K('Tổng Lượt Kiểm Soát', `${n0(stats.total)} lượt`, `${n0(stats.staffList.length)} nhân sự · ${esc(monthTxt)}`, 'color:#38bdf8') +
      K('Số Lượt Đạt', `${n0(stats.datCount)} (${stats.datPct.toFixed(1)}%)`, `Tỷ lệ ATC đạt chuẩn kiểm soát`, 'color:#10b981') +
      K('Số Lượt Không Đạt', `${n0(stats.khongDatCount)} (${stats.khongDatPct.toFixed(1)}%)`, `Cần lưu ý khắc phục${pendingNote}`, 'color:#ef4444') +
      K('Nhân Sự Đạt 100%', `${n0(perfectStaffCount)} / ${n0(stats.staffList.length)} NS`, `Tất cả lượt kiểm soát đều Đạt`, 'color:#f59e0b');
  }

  // 1. Bảng thống kê theo nhân sự
  if (staffBadgeEl) {
    staffBadgeEl.textContent = `${stats.staffList.length} nhân sự`;
  }

  const sSort = ATC_OFFLINE_UI.staffSort[regionKey];
  const sortedStaff = _sortAtcArray(stats.staffList, sSort);
  const sArrow = k => sSort.k === k ? (sSort.dir > 0 ? ' ▲' : ' ▼') : ' ⇅';
  const activeStaff = ATC_OFFLINE_UI.selectedStaff[regionKey] || '';

  if (staffTblEl) {
    if (!sortedStaff.length) {
      staffTblEl.innerHTML = `<tbody><tr><td colspan="7" style="padding:20px;color:var(--mut)">Không có dữ liệu phù hợp bộ lọc.</td></tr></tbody>`;
    } else {
      let html = `<thead><tr>
        <th style="width:52px">STT</th>
        <th onclick="sortAtcStaff('${regionKey}','staffName')" style="text-align:left;min-width:240px">Tên nhân sự${sArrow('staffName')}</th>
        <th onclick="sortAtcStaff('${regionKey}','total')" style="width:105px">Tổng KS${sArrow('total')}</th>
        <th onclick="sortAtcStaff('${regionKey}','datCount')" style="width:105px">Đạt (SL)${sArrow('datCount')}</th>
        <th onclick="sortAtcStaff('${regionKey}','datPct')" style="min-width:165px">Tỷ Lệ Đạt (%)${sArrow('datPct')}</th>
        <th onclick="sortAtcStaff('${regionKey}','khongDatCount')" style="width:120px">Không Đạt (SL)${sArrow('khongDatCount')}</th>
        <th onclick="sortAtcStaff('${regionKey}','khongDatPct')" style="min-width:165px">Tỷ Lệ Không Đạt (%)${sArrow('khongDatPct')}</th>
      </tr></thead><tbody>`;

      sortedStaff.forEach((st, idx) => {
        const isSel = activeStaff === st.staffName;
        const datColor = st.datPct >= 80 ? '#10b981' : (st.datPct >= 50 ? '#f59e0b' : '#ef4444');
        const kdatColor = st.khongDatPct > 0 ? '#ef4444' : 'var(--mut)';

        html += `<tr class="atc-staff-row${isSel ? ' atc-staff-active' : ''}" onclick="toggleAtcStaffFilter('${regionKey}', '${esc(st.staffName).replace(/'/g, "\\'")}')" title="Bấm để lọc danh sách chi tiết của nhân sự này">
          <td style="color:var(--mut);font-weight:600">${idx + 1}</td>
          <td style="text-align:left;font-weight:700;color:var(--tx-heading)">${esc(st.staffName)}${st.pendingCount > 0 ? ` <span class="atc-badge-pending" title="Có ${st.pendingCount} lượt chưa đánh giá">${st.pendingCount} chờ chấm</span>` : ''}</td>
          <td style="font-weight:700">${n0(st.total)}</td>
          <td style="font-weight:700;color:#10b981">${n0(st.datCount)}</td>
          <td>
            <div style="display:flex;align-items:center;gap:8px;justify-content:center">
              <div style="flex:1;max-width:80px;height:7px;background:rgba(148,163,184,0.18);border-radius:4px;overflow:hidden">
                <div style="width:${Math.min(100, st.datPct)}%;height:100%;background:${datColor};border-radius:4px"></div>
              </div>
              <span style="font-weight:800;color:${datColor};width:52px;text-align:right">${st.datPct.toFixed(1)}%</span>
            </div>
          </td>
          <td style="font-weight:700;color:${kdatColor}">${n0(st.khongDatCount)}</td>
          <td>
            <div style="display:flex;align-items:center;gap:8px;justify-content:center">
              <div style="flex:1;max-width:80px;height:7px;background:rgba(148,163,184,0.18);border-radius:4px;overflow:hidden">
                <div style="width:${Math.min(100, st.khongDatPct)}%;height:100%;background:#ef4444;border-radius:4px"></div>
              </div>
              <span style="font-weight:700;color:${kdatColor};width:52px;text-align:right">${st.khongDatPct.toFixed(1)}%</span>
            </div>
          </td>
        </tr>`;
      });

      html += `</tbody><tfoot><tr>
        <td>∑</td>
        <td style="text-align:left;text-transform:uppercase">Tổng cộng (${n0(stats.staffList.length)} nhân sự)</td>
        <td style="color:#38bdf8">${n0(stats.total)}</td>
        <td style="color:#10b981">${n0(stats.datCount)}</td>
        <td style="color:#10b981">${stats.datPct.toFixed(1)}%</td>
        <td style="color:#ef4444">${n0(stats.khongDatCount)}</td>
        <td style="color:#ef4444">${stats.khongDatPct.toFixed(1)}%</td>
      </tr></tfoot>`;

      staffTblEl.innerHTML = html;
    }
  }

  // Chip lọc nhân sự đang chọn
  if (filterChipEl) {
    if (activeStaff) {
      filterChipEl.style.display = 'inline-flex';
      filterChipEl.innerHTML = `<span>Đang lọc: <b>${esc(activeStaff)}</b></span> <button type="button" onclick="clearAtcStaffFilter('${regionKey}')" style="padding:1px 6px;font-size:11px;border-radius:99px;margin-left:4px">✕ Bỏ lọc</button>`;
    } else {
      filterChipEl.style.display = 'none';
      filterChipEl.innerHTML = '';
    }
  }

  // 2. Bảng chi tiết 7 cột yêu cầu
  const detailRecords = _getFilteredAtcRecords(regionKey, true);
  if (detailBadgeEl) {
    detailBadgeEl.textContent = `${detailRecords.length} bản ghi`;
  }

  const dSort = ATC_OFFLINE_UI.detailSort[regionKey];
  const sortedDetail = _sortAtcArray(detailRecords, dSort);
  const dArrow = k => dSort.k === k ? (dSort.dir > 0 ? ' ▲' : ' ▼') : ' ⇅';

  if (detailTblEl) {
    if (!sortedDetail.length) {
      detailTblEl.innerHTML = `<tbody><tr><td colspan="8" style="padding:20px;color:var(--mut)">Không có bản ghi nào khớp điều kiện lọc.</td></tr></tbody>`;
    } else {
      let html = `<thead><tr>
        <th style="width:52px">STT</th>
        <th onclick="sortAtcDetail('${regionKey}','retailerId')" style="min-width:110px">Retailer id${dArrow('retailerId')}</th>
        <th onclick="sortAtcDetail('${regionKey}','staffName')" style="text-align:left;min-width:220px">Tên nhân sự${dArrow('staffName')}</th>
        <th onclick="sortAtcDetail('${regionKey}','checkinTime')" style="min-width:155px">Thời gian check-in${dArrow('checkinTime')}</th>
        <th onclick="sortAtcDetail('${regionKey}','dat')" style="width:95px">Đạt${dArrow('dat')}</th>
        <th onclick="sortAtcDetail('${regionKey}','khongDat')" style="width:110px">Không đạt${dArrow('khongDat')}</th>
        <th onclick="sortAtcDetail('${regionKey}','lyDo')" style="text-align:left;min-width:220px">Lý do không đạt${dArrow('lyDo')}</th>
        <th onclick="sortAtcDetail('${regionKey}','ngayKiemSoat')" style="width:120px">Ngày Kiểm Soát${dArrow('ngayKiemSoat')}</th>
      </tr></thead><tbody>`;

      sortedDetail.forEach((rec, idx) => {
        const datBadge = rec.dat
          ? `<span class="atc-badge-dat">✓ Đạt</span>`
          : `<span style="color:var(--mut)">–</span>`;
        const kdatBadge = rec.khongDat
          ? `<span class="atc-badge-kdat">✕ Không đạt</span>`
          : (!rec.dat ? `<span class="atc-badge-pending">Chưa chấm</span>` : `<span style="color:var(--mut)">–</span>`);

        html += `<tr>
          <td style="color:var(--mut);font-weight:600">${idx + 1}</td>
          <td style="font-family:monospace;font-weight:700;color:#38bdf8">${esc(rec.retailerId)}</td>
          <td style="text-align:left;font-weight:600">${esc(rec.staffName)}</td>
          <td>${esc(rec.checkinTime || '–')}</td>
          <td>${datBadge}</td>
          <td>${kdatBadge}</td>
          <td class="atc-reason-cell" style="${rec.lyDo ? 'color:#fca5a5;font-weight:500' : 'color:var(--mut)'}">${esc(rec.lyDo || '–')}</td>
          <td style="font-weight:600">${esc(rec.ngayKiemSoat || '–')}</td>
        </tr>`;
      });

      html += `</tbody>`;
      detailTblEl.innerHTML = html;
    }
  }
}

/**
 * Render toàn bộ Tab Kiểm Soát ATC OFFLINE
 */
function renderAtcOffline() {
  _syncAtcOfflineMonthOptions();

  const reg = ATC_OFFLINE_UI.region || 'all';
  const pillMap = {
    all: 'pillAtcAll',
    nam: 'pillAtcNam',
    bac: 'pillAtcBac'
  };
  Object.entries(pillMap).forEach(([k, id]) => {
    const el = $(id);
    if (el) {
      if (k === reg) el.classList.add('on');
      else el.classList.remove('on');
    }
  });

  const secNam = $('atcSecMienNam');
  const secBac = $('atcSecMienBac');
  if (secNam) secNam.style.display = (reg === 'all' || reg === 'nam') ? 'block' : 'none';
  if (secBac) secBac.style.display = (reg === 'all' || reg === 'bac') ? 'block' : 'none';

  renderAtcOfflineRegion('nam');
  renderAtcOfflineRegion('bac');
}

/* ---------- UI Event Handlers ---------- */
function selectAtcOfflineRegion(reg) {
  if (!['all', 'nam', 'bac'].includes(reg)) reg = 'all';
  ATC_OFFLINE_UI.region = reg;
  renderAtcOffline();
}

function onAtcOfflineMonthChange(val) {
  ATC_OFFLINE_UI.month = val || 'all';
  renderAtcOffline();
}

function onAtcOfflineStatusChange(val) {
  ATC_OFFLINE_UI.status = val || 'all';
  renderAtcOffline();
}

function onAtcOfflineSearch(val) {
  ATC_OFFLINE_UI.query = val || '';
  renderAtcOffline();
}

function toggleAtcStaffFilter(regionKey, staffName) {
  ATC_OFFLINE_UI.selectedStaff[regionKey] =
    ATC_OFFLINE_UI.selectedStaff[regionKey] === staffName ? '' : staffName;
  renderAtcOfflineRegion(regionKey);
}

function clearAtcStaffFilter(regionKey) {
  ATC_OFFLINE_UI.selectedStaff[regionKey] = '';
  renderAtcOfflineRegion(regionKey);
}

function sortAtcStaff(regionKey, key) {
  const s = ATC_OFFLINE_UI.staffSort[regionKey];
  if (s.k === key) s.dir *= -1;
  else {
    s.k = key;
    s.dir = key === 'staffName' ? 1 : -1;
  }
  renderAtcOfflineRegion(regionKey);
}

function sortAtcDetail(regionKey, key) {
  const s = ATC_OFFLINE_UI.detailSort[regionKey];
  if (s.k === key) s.dir *= -1;
  else {
    s.k = key;
    s.dir = (key === 'staffName' || key === 'lyDo' || key === 'retailerId') ? 1 : -1;
  }
  renderAtcOfflineRegion(regionKey);
}

/* ---------- CSV Export ---------- */
function _csvDownload(filename, rows) {
  const csv = rows.map(r => r.map(c => `"${String(c == null ? '' : c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportAtcOfflineCsv(regionKey, kind) {
  const regionLabel = regionKey === 'nam' ? 'MienNam' : 'MienBac';
  const regionTitle = regionKey === 'nam' ? 'MIỀN NAM' : 'MIỀN BẮC';
  const monthLabel = _formatAtcMonthLabel(ATC_OFFLINE_UI.month);
  const dateTag = new Date().toISOString().slice(0, 10);

  if (kind === 'staff') {
    const stats = computeAtcStaffStats(_getFilteredAtcRecords(regionKey, false));
    const sorted = _sortAtcArray(stats.staffList, ATC_OFFLINE_UI.staffSort[regionKey]);
    const rows = [
      [`THỐNG KÊ KIỂM SOÁT ATC OFFLINE THEO NHÂN SỰ - ${regionTitle} (${monthLabel})`],
      ['STT', 'Tên nhân sự', 'Tổng KS', 'Đạt (SL)', 'Tỷ lệ Đạt (%)', 'Không đạt (SL)', 'Tỷ lệ Không đạt (%)']
    ];
    sorted.forEach((st, i) => {
      rows.push([i + 1, st.staffName, st.total, st.datCount, st.datPct.toFixed(1) + '%', st.khongDatCount, st.khongDatPct.toFixed(1) + '%']);
    });
    rows.push(['TỔNG CỘNG', `${stats.staffList.length} nhân sự`, stats.total, stats.datCount, stats.datPct.toFixed(1) + '%', stats.khongDatCount, stats.khongDatPct.toFixed(1) + '%']);
    _csvDownload(`KiemSoat_ATC_NhanSu_${regionLabel}_${dateTag}.csv`, rows);
  } else {
    const records = _sortAtcArray(_getFilteredAtcRecords(regionKey, true), ATC_OFFLINE_UI.detailSort[regionKey]);
    const rows = [
      [`CHI TIẾT KIỂM SOÁT ATC OFFLINE - ${regionTitle} (${monthLabel})`],
      ['STT', 'Retailer id', 'Tên nhân sự', 'Thời gian check-in', 'Đạt', 'Không đạt', 'Lý do không đạt', 'Ngày Kiểm Soát']
    ];
    records.forEach((r, i) => {
      rows.push([i + 1, r.retailerId, r.staffName, r.checkinTime, r.dat ? 'TRUE' : 'FALSE', r.khongDat ? 'TRUE' : 'FALSE', r.lyDo, r.ngayKiemSoat]);
    });
    _csvDownload(`KiemSoat_ATC_ChiTiet_${regionLabel}_${dateTag}.csv`, rows);
  }
  if (typeof showToast === 'function') showToast(`Đã xuất file CSV ${regionTitle} thành công!`, true);
}

function exportAtcOfflineAllCsv() {
  const monthLabel = _formatAtcMonthLabel(ATC_OFFLINE_UI.month);
  const dateTag = new Date().toISOString().slice(0, 10);
  const rows = [
    [`BÁO CÁO TỔNG HỢP KIỂM SOÁT ATC OFFLINE (${monthLabel})`],
    ['Thời gian xuất: ' + new Date().toLocaleString('vi-VN')],
    []
  ];

  ['nam', 'bac'].forEach(rk => {
    const title = rk === 'nam' ? 'MIỀN NAM (Sheet Mien Nam)' : 'MIỀN BẮC (Sheet Mien Bac)';
    const baseRecs = _getFilteredAtcRecords(rk, false);
    const stats = computeAtcStaffStats(baseRecs);
    const detailRecs = _sortAtcArray(_getFilteredAtcRecords(rk, true), ATC_OFFLINE_UI.detailSort[rk]);

    rows.push([`=== ${title}: THỐNG KÊ THEO NHÂN SỰ ===`]);
    rows.push(['STT', 'Tên nhân sự', 'Tổng KS', 'Đạt (SL)', 'Tỷ lệ Đạt (%)', 'Không đạt (SL)', 'Tỷ lệ Không đạt (%)']);
    _sortAtcArray(stats.staffList, ATC_OFFLINE_UI.staffSort[rk]).forEach((st, i) => {
      rows.push([i + 1, st.staffName, st.total, st.datCount, st.datPct.toFixed(1) + '%', st.khongDatCount, st.khongDatPct.toFixed(1) + '%']);
    });
    rows.push(['TỔNG CỘNG', `${stats.staffList.length} nhân sự`, stats.total, stats.datCount, stats.datPct.toFixed(1) + '%', stats.khongDatCount, stats.khongDatPct.toFixed(1) + '%']);
    rows.push([]);

    rows.push([`=== ${title}: DANH SÁCH CHI TIẾT ===`]);
    rows.push(['STT', 'Retailer id', 'Tên nhân sự', 'Thời gian check-in', 'Đạt', 'Không đạt', 'Lý do không đạt', 'Ngày Kiểm Soát']);
    detailRecs.forEach((r, i) => {
      rows.push([i + 1, r.retailerId, r.staffName, r.checkinTime, r.dat ? 'TRUE' : 'FALSE', r.khongDat ? 'TRUE' : 'FALSE', r.lyDo, r.ngayKiemSoat]);
    });
    rows.push([]);
  });

  _csvDownload(`KiemSoat_ATC_OFFLINE_TatCa_${dateTag}.csv`, rows);
  if (typeof showToast === 'function') showToast('Đã xuất toàn bộ báo cáo Kiểm Soát ATC OFFLINE!', true);
}
