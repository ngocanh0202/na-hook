{
const D = window.TIEN_DO, C = window.CAU_HINH
const $ = id => document.getElementById(id)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const pct = i => { const p = i.d / i.n * 100; return p > 99 && i.d < i.n ? 99 : Math.round(p) }
// Tên file hoặc mã lẻ không cần dịch, nên từ 99,5% trở lên coi là xong.
const state = i => i.d / i.n >= .995 ? 'done' : i.d / i.n >= .15 ? 'doing' : 'wait'
// Nền tối là mặc định; nhớ lựa chọn của người xem.
const root = document.documentElement
const label = () => { const t = root.dataset.theme === 'light' ? 'tối' : 'sáng'; $('doi-nen').ariaLabel = $('doi-nen').title = `Chuyển sang nền ${t}` }
$('doi-nen').onclick = () => {
  const light = root.dataset.theme !== 'light'
  if (light) root.dataset.theme = 'light'; else delete root.dataset.theme
  try { localStorage.setItem('giao-dien', light ? 'light' : 'dark') } catch {}
  label()
}
label()
const NAME = { done: 'Đã dịch', doing: 'Đang dịch', wait: 'Chưa dịch' }
const vn = n => n.toLocaleString('vi-VN')
const count = (a, s) => a.filter(i => state(i) === s).length
const done = s => count(s.items, 'done')
const image = slot => C.anh?.[slot] ? `<img src="anh/${encodeURIComponent(C.anh[slot])}" alt="" loading="lazy">` : ''

// Phần chữ lấy từ config.js.
if (C.anh?.bia) $('dau').insertAdjacentHTML('afterbegin', `<img class="art" src="anh/${encodeURIComponent(C.anh.bia)}" alt="" fetchpriority="high">`)
$('tom-tat').textContent = (C.gioiThieu || '').replace(/\{([a-z0-9-]+)(\.n)?\}/g, (all, id, n) => {
  const s = D.sections.find(x => x.id === id)
  return s ? (n ? s.items.length : done(s)) : n ? all : '0'
})
$('canh-bao').innerHTML = image('canh-bao') + '<h3>Đọc trước khi cài</h3>' + (C.canhBao || []).map(i => `<p>${i.ten ? `<b>${esc(i.ten)}</b> ` : ''}${esc(i.noiDung)}</p>`).join('')
$('buoc-cai').innerHTML = (C.buocCai || []).map(i => `<li><h3>${esc(i.ten)}</h3><p>${esc(i.noiDung)}</p></li>`).join('')
$('cau-hoi').innerHTML = [...(C.hoiDap || []), { hoi: '“Đang dịch” và “Chưa dịch” khác nhau ra sao?', dap: '“Đang dịch” là đã có một phần đáng kể. “Chưa dịch” là mới có vài câu ngắn hoặc chưa có gì, coi như bạn vẫn đọc chữ gốc.' }]
  .map((i, n) => `<details${n ? '' : ' open'}><summary>${esc(i.hoi)}</summary><p>${esc(i.dap)}</p></details>`).join('')

$('ngay').textContent = D.updated
$('so-lieu').innerHTML = [
  ...D.sections.filter(s => s.stat !== false).slice(0, 3).map(s => [`${done(s)}/${s.items.length}`, s.label]),
  [`${D.total.n ? pct(D.total) : 0}%`, `toàn bộ chữ trong game (${vn(D.total.d)} trên ${vn(D.total.n)} câu)`],
].map(([a, b]) => `<div><dt>${esc(b)}</dt><dd>${a}</dd></div>`).join('')

let filter = 'all', q = ''
const open = new Set()
const LIMIT = 12
const plain = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
const row = i => `<div class="row ${state(i)}"><div><b>${esc(i.name)}</b>${i.desc ? `<small>${esc(i.desc)}</small>` : ''}</div><span class="tag">${NAME[state(i)]}</span><div class="bar"><i style="--p:${pct(i)}%"></i><span class="pct">${pct(i)}%</span></div></div>`

function draw() {
  const all = D.sections.flatMap(s => s.items)
  $('loc').innerHTML = [['all', 'Tất cả', all.length], ...Object.keys(NAME).map(s => [s, NAME[s], count(all, s)])]
    .map(([k, t, n]) => `<button type="button" data-k="${k}" aria-pressed="${k === filter}">${t} (${n})</button>`).join('')
  const html = D.sections.map(s => {
    const list = s.items.filter(i => (filter === 'all' || state(i) === filter) &&
      (!q || plain(`${s.unit || ''} ${i.name} ${i.desc} ${s.title}`).includes(plain(q))))
    if (!list.length) return ''
    const cut = s.style !== 'grid' && !open.has(s.id) && !q && list.length > LIMIT
    const body = s.style === 'grid'
      ? `<ul class="chaps">${list.map(i => { const t = esc(`${s.unit || ''} ${i.name}: ${NAME[state(i)]}`.trim()); return `<li class="${state(i)}" title="${t}" aria-label="${t}">${esc(i.name)}</li>` }).join('')}</ul>`
      : `<div class="rows">${(cut ? list.slice(0, LIMIT) : list).map(row).join('')}</div>${cut ? `<button type="button" class="more" data-more="${s.id}">Xem đủ ${list.length} mục</button>` : ''}`
    return `<section class="group"><header class="${s.id}">${image(s.id)}<h3>${esc(s.title)}</h3><p>${esc(s.desc)}</p><b>Đã dịch ${done(s)}/${s.items.length}</b></header>${body}</section>`
  }).join('')
  $('bang').innerHTML = html || '<p class="none">Không có mục nào khớp. Thử từ khác hoặc chọn Tất cả.</p>'
}
$('loc').onclick = e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.k; draw(); $('loc').querySelector(`[data-k=${filter}]`).focus() } }
$('tim').oninput = e => { q = e.target.value.trim(); draw() }
$('bang').onclick = e => { const id = e.target.dataset.more; if (id) { open.add(id); draw() } }
draw()

// Link tải: cấu hình tay, nếu không thì lấy bản phát hành mới nhất của repo.
const show = (url, text) => { $('nut-tai').href = url; $('nut-tai').hidden = false; $('tai-mo-ta').textContent = text }
const user = location.hostname.match(/^(.+)\.github\.io$/i)?.[1]
const repo = C.repo || D.repo || (user ? `${user}/${location.pathname.split('/')[1] || location.hostname}` : '')
const missing = 'Bản tải chưa được đăng. Bạn quay lại sau nhé.'
if (/^https:\/\//.test(C.linkTai || '')) show(C.linkTai, `Dành cho ${C.ten} trên Windows.`)
else if (repo) fetch(`https://api.github.com/repos/${repo}/releases/latest`)
  .then(r => { if (r.status === 404) return null; if (!r.ok) throw r.status; return r.json() })
  .then(r => {
    const f = r?.assets?.find(a => /\.exe$/i.test(a.name))
    if (!f) { $('tai-mo-ta').textContent = missing; return }
    show(f.browser_download_url, `${r.name || r.tag_name}. Dành cho Windows, đăng ngày ${new Date(r.published_at).toLocaleDateString('vi-VN')}, nặng ${Math.max(1, Math.round(f.size / 1048576))} MB.`)
  })
  .catch(() => show(`https://github.com/${repo}/releases/latest`, 'Mở trang tải trên GitHub rồi chọn file .exe.'))
else $('tai-mo-ta').textContent = missing

const contact = /^(https:\/\/|mailto:)/.test(C.lienHe || '') ? C.lienHe : repo ? `https://github.com/${repo}/issues` : ''
$('chan-trang').innerHTML = `<p><b>${esc(C.ten)} Việt hóa</b> là dự án miễn phí của người hâm mộ, không thuộc và không được ${esc(C.chuSoHuu)} bảo trợ. ${Object.keys(C.anh || {}).length ? 'Hình ảnh trên trang lấy từ game; tên game, hình ảnh' : 'Tên game'} và nội dung gốc thuộc về chủ sở hữu.</p>` +
  (contact ? `<p>Báo lỗi bản dịch hoặc yêu cầu gỡ nội dung: <a href="${esc(contact)}">liên hệ tại đây</a>.</p>` : '')
}
