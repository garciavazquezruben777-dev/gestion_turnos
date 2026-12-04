const firebaseConfig = {
  apiKey: "AIzaSyCm3RfRMKUFlbLLnalqyyzaUAnQl2hzhVU",
  authDomain: "gestion-turnos-30931.firebaseapp.com",
  projectId: "gestion-turnos-30931",
  storageBucket: "gestion-turnos-30931.firebasestorage.app",
  messagingSenderId: "384564408646",
  appId: "1:384564408646:web:40a1deb34358d8e7b63547",
  measurementId: "G-Y793SYC5SE"
};

let auth;
let db;
let collection, onSnapshot, doc, setDoc, deleteDoc;
let signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut;
let isDemo = false;

// State
let workers = [];
let leaves = {};
let currentDate = new Date(); // Represents the month being viewed
let unsubscribeWorkers = null;
let unsubscribeLeaves = null;
let currentWorkerProfile = null; // To track if the user has created their worker profile

const SHIFT_CYCLE = ['M', 'M', 'T', 'T', 'N', 'N', 'S', 'L', 'L', 'L', 'L', 'L'];
const MS_PER_DAY = 1000 * 60 * 60 * 24;

const FESTIVOS_LPGC = [
    // 2024
    '2024-01-01', '2024-01-06', '2024-02-13', '2024-03-28', '2024-03-29', '2024-05-01', '2024-05-30', '2024-06-24', '2024-08-15', '2024-09-09', '2024-10-12', '2024-11-01', '2024-12-06', '2024-12-25',
    // 2025
    '2025-01-01', '2025-01-06', '2025-03-04', '2025-04-17', '2025-04-18', '2025-05-01', '2025-05-30', '2025-06-24', '2025-08-15', '2025-09-08', '2025-10-12', '2025-11-01', '2025-12-06', '2025-12-08', '2025-12-25',
    // 2026
    '2026-01-01', '2026-01-06', '2026-02-17', '2026-04-02', '2026-04-03', '2026-05-01', '2026-05-30', '2026-06-24', '2026-08-15', '2026-09-08', '2026-10-12', '2026-11-01', '2026-12-06', '2026-12-08', '2026-12-25',
    // 2027
    '2027-01-01', '2027-01-06', '2027-02-09', '2027-03-25', '2027-03-26', '2027-05-01', '2027-05-30', '2027-06-24', '2027-08-16', '2027-09-08', '2027-10-12', '2027-11-01', '2027-12-06', '2027-12-08', '2027-12-25'
];

function isHabil(dateStr) {
    const date = new Date(dateStr + 'T00:00:00');
    const day = date.getDay();
    if (day === 0 || day === 6) return false; // Fines de semana no son hábiles
    if (FESTIVOS_LPGC.includes(dateStr)) return false; // Festivos no son hábiles
    return true;
}

const leaveLabels = { V: 'Vacaciones', AP: 'Asuntos propios', DC: 'Días de Canarias', SS: 'Semana Santa', NAV: 'Navidad' };

function canUsePreviousYear(type) {
    return type === 'V' || type === 'AP';
}

function annualBalances(worker, year, skipDate) {
    const configured = worker.balances?.[year];
    const totals = { V: configured?.V, AP: configured?.AP, DC: 5, SS: 3, NAV: 3 };
    const used = { V: 0, AP: 0, DC: 0, SS: 0, NAV: 0 };
    const prefix = worker.id + '_';
    for (const [key, leave] of Object.entries(leaves)) {
        if (!key.startsWith(prefix) || !Object.hasOwn(used, leave.type)) continue;
        const date = key.slice(prefix.length);
        const chargeYear = canUsePreviousYear(leave.type) && leave.balanceYear
            ? leave.balanceYear : date.slice(0, 4);
        if (String(chargeYear) !== String(year) || date === skipDate) continue;
        if (leave.type !== 'V' || isHabil(date)) used[leave.type]++;
    }
    return { totals, used };
}

// Time helpers
function calculateMinutesDifference(shift, actualTimeStr, isExtra) {
    if (!actualTimeStr || !shift) return 0;
    
    const [aH, aM] = actualTimeStr.split(':').map(Number);
    let actualMins = aH * 60 + aM;
    
    let endMins = 0;
    if (shift === 'M') endMins = 14 * 60;
    else if (shift === 'T') endMins = 22 * 60;
    else if (shift === 'N') endMins = 6 * 60;
    else return 0;
    
    if (shift === 'N') {
        if (actualMins > 12 * 60) actualMins -= 24 * 60;
    } else if (shift === 'T') {
        if (actualMins < 12 * 60 && isExtra) actualMins += 24 * 60;
    }
    
    if (isExtra) {
        return Math.max(0, actualMins - endMins);
    } else {
        return Math.max(0, endMins - actualMins);
    }
}

function getActualTimeStr(shift, diffMinutes, isExtra) {
    if (!shift || !diffMinutes) return "";
    
    let endMins = 0;
    if (shift === 'M') endMins = 14 * 60;
    else if (shift === 'T') endMins = 22 * 60;
    else if (shift === 'N') endMins = 6 * 60;
    else return "";
    
    let actualMins = isExtra ? endMins + diffMinutes : endMins - diffMinutes;
    
    while (actualMins < 0) actualMins += 24 * 60;
    actualMins = actualMins % (24 * 60);
    
    const h = Math.floor(actualMins / 60);
    const m = actualMins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// DOM Elements
const calendarHeader = document.getElementById('calendar-header');
const calendarBody = document.getElementById('calendar-body');
const workerList = document.getElementById('worker-list');
const currentMonthDisplay = document.getElementById('current-month-display');

// Init
function init() {
    renderWorkerList();
    renderCalendar();

    // Listen to workers
    unsubscribeWorkers = onSnapshot(collection(db, "workers"), (snapshot) => {
        workers = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        
        // Comprobar si el usuario actual tiene perfil
        const user = auth.currentUser;
        if (user) {
            currentWorkerProfile = workers.find(w => w.uid === user.uid);
            // Si acaba de registrarse y no tiene perfil, le forzamos a crearlo (abrir modal)
            if (!currentWorkerProfile && !document.getElementById('worker-modal').classList.contains('active')) {
                openWorkerModal();
            }
        }
        
        renderWorkerList();
        renderCalendar();
        if (document.getElementById('view-stats').classList.contains('active')) {
            renderStats();
        }
    }, (error) => {
        console.error("Error al cargar funcionarios:", error);
    });

    // Listen to leaves
    unsubscribeLeaves = onSnapshot(collection(db, "leaves"), (snapshot) => {
        leaves = {};
        snapshot.docs.forEach(d => {
            leaves[d.id] = d.data();
        });
        renderWorkerList();
        renderCalendar();
        if (document.getElementById('view-stats').classList.contains('active')) {
            renderStats();
        }
    }, (error) => {
        console.error("Error al cargar ausencias:", error);
    });
}

function stopListeners() {
    if (unsubscribeWorkers) unsubscribeWorkers();
    if (unsubscribeLeaves) unsubscribeLeaves();
    workers = [];
    leaves = {};
    currentWorkerProfile = null;
}

// Logic
function getShiftForDate(cycleStartDateStr, targetDate) {
    const startDate = new Date(cycleStartDateStr + 'T00:00:00'); // Local time zone start
    const target = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    const start = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
    
    // Calculate difference in days
    const diffTime = target - start;
    const diffDays = Math.floor(diffTime / MS_PER_DAY);
    
    if (diffDays < 0) return null; // Before they started

    const cycleIndex = diffDays % 12;
    return SHIFT_CYCLE[cycleIndex];
}

function getLeaveForDate(workerId, dateStr) {
    return leaves[`${workerId}_${dateStr}`];
}

// Rendering
function calculateBalance(workerId) {
    let balance = 0;
    for (const key in leaves) {
        if (key.startsWith(workerId + '_')) {
            const data = leaves[key];
            if (data.extraMinutes) balance += data.extraMinutes;
            if (data.minusMinutes) balance -= data.minusMinutes;
        }
    }
    return balance;
}

function renderWorkerList() {
    workerList.innerHTML = '';
    const viewYear = currentDate.getFullYear().toString();
    const currentUser = auth.currentUser;
    
    workers.forEach(w => {
        const balance = calculateBalance(w.id);
        const balanceStr = balance >= 0 ? `+${balance}m` : `${balance}m`;
        const balanceColor = balance >= 0 ? 'var(--shift-l)' : 'var(--absence)';
        
        const isOwner = currentUser && w.uid === currentUser.uid;
        
        const li = document.createElement('li');
        li.className = 'worker-item';
        li.innerHTML = `
            <span style="display:flex; flex-direction:column;">
                ${w.name} ${isOwner ? '<small style="color:var(--shift-l)">(Tú)</small>' : ''}
                <small style="color: ${balanceColor}; font-size: 11px; margin-top: 2px;">Saldo: ${balanceStr}</small>
            </span>
            <div>
                <button class="btn-icon" onclick="openInfoModal('${w.id}', '${viewYear}')" title="Resumen Anual"><i class="fa-solid fa-list-check" style="font-size:12px;"></i></button>
                ${isOwner && !isDemo ? `<button class="btn-icon" onclick="deleteWorker('${w.id}')" title="Eliminar"><i class="fa-solid fa-trash" style="font-size:12px;"></i></button>` : ''}
            </div>
        `;
        workerList.appendChild(li);
    });
}

function renderCalendar() {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    
    const actualYear = new Date().getFullYear();
    const owner = workers.find(w => w.uid === auth.currentUser?.uid);
    const notice = document.getElementById('annual-notice');
    notice.hidden = !owner || !!owner.balances?.[actualYear];
    if (!notice.hidden) {
        document.getElementById('annual-notice-text').textContent = 'Indica tus días de vacaciones y asuntos propios de ' + actualYear + '.';
        document.getElementById('annual-config').onclick = () => window.openBalanceModal(owner.id, actualYear);
    }
    const monthNames = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
    currentMonthDisplay.textContent = `${monthNames[month]} ${year}`;
    
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    
    // Update grid templates
    calendarHeader.style.gridTemplateColumns = `200px repeat(${daysInMonth}, minmax(40px, 1fr))`;
    
    const today = new Date();
    const todayDay = today.getFullYear() === year && today.getMonth() === month ? today.getDate() : 0;

    // Render Header
    calendarHeader.innerHTML = '<div class="worker-name-cell" style="border-right: 1px solid var(--border); font-weight: bold; justify-content: center; border-top-left-radius: 16px;">Funcionarios</div>';
    
    const dayNames = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];
    
    for (let d = 1; d <= daysInMonth; d++) {
        const date = new Date(year, month, d);
        const dayOfWeek = date.getDay();
        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
        
        const headerDiv = document.createElement('div');
        headerDiv.className = `day-header ${isWeekend ? 'weekend' : ''}`;
        headerDiv.classList.toggle('is-today', d === todayDay);
        headerDiv.innerHTML = `<span>${dayNames[dayOfWeek]}</span><strong>${d}</strong>`;
        calendarHeader.appendChild(headerDiv);
    }
    
    // Render Body
    calendarBody.innerHTML = '';
    
    if (workers.length === 0) {
        calendarBody.innerHTML = '<div style="padding: 24px; text-align: center; color: var(--text-secondary);">No hay funcionarios. Añade uno para ver el cuadrante.</div>';
        return;
    }

    workers.forEach(worker => {
        const row = document.createElement('div');
        row.className = 'worker-row';
        row.style.gridTemplateColumns = `200px repeat(${daysInMonth}, minmax(40px, 1fr))`;
        
        const nameCell = document.createElement('div');
        nameCell.className = 'worker-name-cell';
        
        const isOwner = auth.currentUser && worker.uid === auth.currentUser.uid;
        
        nameCell.textContent = worker.name;
        if (isOwner) {
            const edit = document.createElement('button');
            edit.className = 'btn btn-secondary quota-edit';
            edit.textContent = worker.balances?.[year] ? 'Editar cupos' : 'Configurar cupos';
            edit.onclick = () => window.openBalanceModal(worker.id, year);
            nameCell.appendChild(edit);
        }

        row.appendChild(nameCell);
        const weekdays = document.createElement('div');
        weekdays.className = 'mobile-weekdays';
        for (const label of ['L', 'M', 'X', 'J', 'V', 'S', 'D']) {
            const day = document.createElement('span');
            day.textContent = label;
            weekdays.appendChild(day);
        }
        row.appendChild(weekdays);
        
        for (let d = 1; d <= daysInMonth; d++) {
            const date = new Date(year, month, d);
            const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            
            const dayOfWeek = date.getDay();
            const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
            
            const shift = getShiftForDate(worker.cycleStartDate, date);
            const leave = getLeaveForDate(worker.id, dateStr);
            
            const cell = document.createElement(isOwner ? 'button' : 'div');
            cell.className = `day-cell ${isWeekend ? 'weekend' : ''}`;
            
            cell.classList.toggle('is-today', d === todayDay);
            cell.dataset.day = d;
            if (d === 1) cell.style.setProperty('--first-column', (dayOfWeek + 6) % 7 + 1);
            cell.setAttribute('aria-label', [worker.name, dateStr, leave?.type || shift].filter(Boolean).join(', '));
            if (isOwner) {
                cell.type = 'button';
                cell.onclick = () => openLeaveModal(worker, date, dateStr, shift, leave);
            } else {
                cell.style.cursor = 'default';
            }
            
            let extraMinsTag = '';
            if (leave && leave.extraMinutes && leave.extraMinutes > 0) {
                extraMinsTag = `<div class="extra-mins-tag">+${leave.extraMinutes}m</div>`;
            }
            
            let minusMinsTag = '';
            if (leave && leave.minusMinutes && leave.minusMinutes > 0) {
                minusMinsTag = `<div class="minus-mins-tag">-${leave.minusMinutes}m</div>`;
            }
            
            const tags = extraMinsTag + minusMinsTag;
            
            if (leave && leave.type) {
                // If there's a leave
                if (leave.type === 'J' && leave.hours < 8 && shift) {
                    // Partial leave, show shift but mark it
                    cell.innerHTML = `
                        <div class="badge shift-${shift.toLowerCase()}">
                            ${shift}
                            <div class="badge absence-partial" style="position:absolute; width:16px; height:16px; font-size:10px; top:-5px; right:-5px; box-shadow:none;">J</div>
                        </div>
                        <span class="hours-tag">-${leave.hours}h</span>
                        ${tags}
                    `;
                } else {
                    // Full leave
                    cell.innerHTML = `<div class="badge absence">${leave.type}</div>${tags}`;
                }
            } else if (shift) {
                // Normal shift
                cell.innerHTML = `<div class="badge shift-${shift.toLowerCase()}">${shift}</div>${tags}`;
            } else if (tags) {
                cell.innerHTML = `${tags}`;
            }
            
            row.appendChild(cell);
        }
        
        calendarBody.appendChild(row);
    });
}

// Navigation
function prevMonth() {
    currentDate.setMonth(currentDate.getMonth() - 1, 1);
    renderCalendar();
    renderWorkerList();
}

function nextMonth() {
    currentDate.setMonth(currentDate.getMonth() + 1, 1);
    renderCalendar();
    renderWorkerList();
}

function goToToday() {
    currentDate = new Date();
    renderCalendar();
    renderWorkerList();
}

// Worker Modal
function openWorkerModal() {
    // Si el usuario ya tiene un perfil, no le dejamos crear otro para simplificar
    if (currentWorkerProfile) {
        alert("Ya has creado tu perfil de funcionario. No puedes crear otro.");
        return;
    }
    document.getElementById('worker-modal').classList.add('active');
    document.getElementById('worker-name').focus();
}

function closeWorkerModal() {
    if (!currentWorkerProfile) {
        alert("Debes rellenar y guardar tus datos para poder usar la aplicación.");
        return;
    }
    document.getElementById('worker-modal').classList.remove('active');
    document.getElementById('worker-form').reset();
}

document.getElementById('worker-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('worker-name').value;
    const startDate = document.getElementById('worker-start-date').value;
    
    const currentYear = new Date().getFullYear().toString();
    const v = parseInt(document.getElementById('worker-v').value, 10);
    const ap = parseInt(document.getElementById('worker-ap').value, 10);
    
    const newId = Date.now().toString();
    const user = auth.currentUser;
    if (!user) return;
    
    // Cerramos la ventana inmediatamente para dar sensación de rapidez
    document.getElementById('worker-modal').classList.remove('active');
    
    try {
        await setDoc(doc(db, "workers", newId), {
            uid: user.uid,
            name,
            cycleStartDate: startDate,
            balances: {
                [currentYear]: { V: v, AP: ap }
            }
        });
        currentWorkerProfile = true; // Para que no obligue a abrir
    } catch (error) {
        alert("Error al guardar en la nube: " + error.message);
    }
});

async function deleteWorker(id) {
    if (confirm('¿Estás seguro de que quieres eliminar a este funcionario?')) {
        await deleteDoc(doc(db, "workers", id));
        
        // Also delete all their leaves (optional, but good practice). 
        // In a real prod environment we'd do a batch, but for now it's okay.
        for (const key in leaves) {
            if (key.startsWith(id + '_')) {
                deleteDoc(doc(db, "leaves", key));
            }
        }
    }
}

// Leave Modal
let currentLeaveModalState;

function updateLeaveYears(preferredYear) {
    const { worker, dateStr } = currentLeaveModalState;
    const type = document.getElementById('leave-type').value;
    const year = Number(dateStr.slice(0, 4));
    const select = document.getElementById('leave-year');
    select.replaceChildren(new Option(String(year), String(year)));
    const previous = annualBalances(worker, year - 1, dateStr);
    const remaining = previous.totals[type] - previous.used[type];
    const saved = getLeaveForDate(worker.id, dateStr);
    const keepSaved = saved?.type === type && Number(saved.balanceYear) === year - 1;
    if (canUsePreviousYear(type) && (remaining > 0 || keepSaved)) {
        select.add(new Option((year - 1) + ' · Saldo anterior', String(year - 1)));
        if (Number(preferredYear) === year - 1) select.value = String(year - 1);
    }
    document.getElementById('leave-year-group').hidden = !canUsePreviousYear(type);
}

function updateLeaveModalPreview() {
    const { worker, dateStr, shift } = currentLeaveModalState;
    const type = document.getElementById('leave-type').value;
    const year = document.getElementById('leave-year').value;
    const { totals, used } = annualBalances(worker, year, dateStr);
    if (Object.hasOwn(used, type) && (type !== 'V' || isHabil(dateStr))) used[type]++;
    const amounts = Object.keys(totals).map(code => totals[code] == null
        ? code + ' pendiente' : (totals[code] - used[code]) + ' ' + code);
    document.getElementById('leave-modal-info').textContent =
        worker.name + ' · ' + dateStr + ' · Turno ' + (shift || 'sin asignar') +
        '\nSaldo tras guardar (' + year + '): ' + amounts.join(' · ');
}

document.getElementById('leave-year').addEventListener('change', updateLeaveModalPreview);

function openLeaveModal(worker, dateObj, dateStr, shift, currentLeave) {
    const modal = document.getElementById('leave-modal');
    currentLeaveModalState = { worker, dateStr, shift };
    document.getElementById('leave-worker-id').value = worker.id;
    document.getElementById('leave-date').value = dateStr;
    document.getElementById('leave-shift').value = shift || "";
    
    if (currentLeave) {
        document.getElementById('leave-type').value = currentLeave.type || "";
        document.getElementById('leave-hours').value = currentLeave.hours || 8;
        document.getElementById('extra-time').value = getActualTimeStr(shift, currentLeave.extraMinutes, true);
        document.getElementById('minus-time').value = getActualTimeStr(shift, currentLeave.minusMinutes, false);
    } else {
        document.getElementById('leave-type').value = "";
        document.getElementById('leave-hours').value = 8;
        document.getElementById('extra-time').value = "";
        document.getElementById('minus-time').value = "";
    }
    
    toggleHoursField(currentLeave?.balanceYear);
    modal.classList.add('active');
}

function closeLeaveModal() {
    document.getElementById('leave-modal').classList.remove('active');
    document.getElementById('leave-form').reset();
}

function toggleHoursField(preferredYear) {
    updateLeaveYears(preferredYear);
    const type = document.getElementById('leave-type').value;
    const hoursGroup = document.getElementById('hours-group');
    if (type === 'J') {
        hoursGroup.style.display = 'flex';
    } else {
        hoursGroup.style.display = 'none';
    }
    updateLeaveModalPreview();
}

document.getElementById('leave-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const workerId = document.getElementById('leave-worker-id').value;
    const dateStr = document.getElementById('leave-date').value;
    const shift = document.getElementById('leave-shift').value;
    const type = document.getElementById('leave-type').value;
    const hours = parseInt(document.getElementById('leave-hours').value, 10);
    
    const extraTimeStr = document.getElementById('extra-time').value;
    const minusTimeStr = document.getElementById('minus-time').value;
    
    const extraMinutes = calculateMinutesDifference(shift, extraTimeStr, true);
    const minusMinutes = calculateMinutesDifference(shift, minusTimeStr, false);
    
    const key = `${workerId}_${dateStr}`;
    
    const charge = canUsePreviousYear(type) ? { balanceYear: Number(document.getElementById('leave-year').value) } : {};
    const clearLeave = (type === "NONE" || type === "") && extraMinutes === 0 && minusMinutes === 0;
    if (isDemo) {
        if (clearLeave) {
            delete leaves[key];
        } else {
            leaves[key] = { ...charge, type: type === "NONE" ? "" : type, hours, extraMinutes, minusMinutes };
        }
        renderCalendar();
        renderWorkerList();
        closeLeaveModal();
        return;
    }

    if (clearLeave) {
        await deleteDoc(doc(db, "leaves", key));
    } else {
        await setDoc(doc(db, "leaves", key), { 
            ...charge,
            uid: auth.currentUser.uid,
            type: type === "NONE" ? "" : type, 
            hours, 
            extraMinutes,
            minusMinutes
        });
    }
    
    closeLeaveModal();
});

// View Navigation & Stats Chart
let chartInstance = null;

function switchTab(tab) {
    document.getElementById('view-calendar').classList.remove('active');
    document.getElementById('view-stats').classList.remove('active');
    
    document.getElementById('btn-tab-calendar').style.background = 'transparent';
    document.getElementById('btn-tab-stats').style.background = 'transparent';
    
    document.getElementById(`view-${tab}`).classList.add('active');
    document.getElementById(`btn-tab-${tab}`).style.background = 'rgba(255,255,255,0.1)';
    
    if (tab === 'stats') {
        renderStats();
    }
    
    // Close sidebar on mobile
    if (window.innerWidth <= 768) {
        document.querySelector('.sidebar').classList.remove('active');
    }
}

function renderStats() {
    if (typeof Chart === 'undefined') return;
    const ctx = document.getElementById('stats-chart').getContext('2d');
    
    const labels = [];
    const extraData = [];
    const minusData = [];
    
    workers.forEach(w => {
        labels.push(w.name);
        let extra = 0;
        let minus = 0;
        for (const key in leaves) {
            if (key.startsWith(w.id + '_')) {
                if (leaves[key].extraMinutes) extra += leaves[key].extraMinutes;
                if (leaves[key].minusMinutes) minus += leaves[key].minusMinutes;
            }
        }
        extraData.push((extra / 60).toFixed(2));
        minusData.push((minus / 60).toFixed(2));
    });
    
    if (chartInstance) {
        chartInstance.destroy();
    }
    
    chartInstance = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Horas Trabajadas de Más (+)',
                    data: extraData,
                    backgroundColor: 'rgba(245, 158, 11, 0.7)',
                    borderColor: 'rgba(245, 158, 11, 1)',
                    borderWidth: 1
                },
                {
                    label: 'Horas Compensadas (-)',
                    data: minusData,
                    backgroundColor: 'rgba(239, 68, 68, 0.7)',
                    borderColor: 'rgba(239, 68, 68, 1)',
                    borderWidth: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: true,
                    title: {
                        display: true,
                        text: 'Horas',
                        color: '#94a3b8'
                    },
                    ticks: { color: '#94a3b8' },
                    grid: { color: 'rgba(255, 255, 255, 0.1)' }
                },
                x: {
                    ticks: { color: '#94a3b8' },
                    grid: { display: false }
                }
            },
            plugins: {
                legend: {
                    labels: { color: '#f8fafc' }
                }
            }
        }
    });
}

// Sidebar logic
document.getElementById('sidebar-toggle').addEventListener('click', () => {
    document.querySelector('.sidebar').classList.add('active');
});

document.getElementById('sidebar-close').addEventListener('click', () => {
    document.querySelector('.sidebar').classList.remove('active');
});

// Global Exports
window.openBalanceModal = function(workerId, year) {
    const worker = workers.find(w => w.id === workerId);
    if (!worker) return;
    
    document.getElementById('balance-worker-id').value = workerId;
    document.getElementById('balance-year').value = year;
    document.getElementById('balance-year-display').textContent = year;
    
    const configured = worker.balances?.[year];
    document.getElementById('balance-modal-info').textContent =
        'Introduce el total asignado a este año. Los días pendientes del anterior se eligen al anotar la ausencia.';
    document.getElementById('balance-v').value = configured?.V ?? '';
    document.getElementById('balance-ap').value = configured?.AP ?? '';
    document.getElementById('balance-modal').classList.add('active');
};

window.closeBalanceModal = function() {
    document.getElementById('balance-modal').classList.remove('active');
};

document.getElementById('balance-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const workerId = document.getElementById('balance-worker-id').value;
    const year = document.getElementById('balance-year').value;
    const v = parseInt(document.getElementById('balance-v').value, 10);
    const ap = parseInt(document.getElementById('balance-ap').value, 10);
    
    const worker = workers.find(w => w.id === workerId);
    if (!worker) return;
    
    if (worker.uid !== auth.currentUser?.uid) return;
    const balances = { [year]: { V: v, AP: ap } };
    try {
        if (isDemo) {
            worker.balances = { ...worker.balances, ...balances };
            renderCalendar();
        } else {
            await setDoc(doc(db, "workers", workerId), { balances }, { merge: true });
        }
        window.closeBalanceModal();
    } catch (error) {
        alert("Error al guardar: " + error.message);
    }
});

// Auth Logic
let isRegisterMode = false;

window.toggleAuthMode = function(e) {
    e.preventDefault();
    isRegisterMode = !isRegisterMode;
    document.getElementById('auth-title').textContent = isRegisterMode ? 'Crear Cuenta' : 'Iniciar Sesión';
    document.getElementById('auth-submit-btn').textContent = isRegisterMode ? 'Registrarse' : 'Entrar';
    document.getElementById('auth-toggle-link').textContent = isRegisterMode ? '¿Ya tienes cuenta? Inicia sesión' : '¿No tienes cuenta? Regístrate';
    document.getElementById('auth-error').textContent = "";
};

document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!auth || isDemo) return;
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    const errorDiv = document.getElementById('auth-error');
    const submit = document.getElementById('auth-submit-btn');
    submit.disabled = true;
    errorDiv.textContent = '';
    
    try {
        if (isRegisterMode) {
            await createUserWithEmailAndPassword(auth, email, password);
        } else {
            await signInWithEmailAndPassword(auth, email, password);
        }
    } catch (error) {
        let msg = error.message;
        if (error.code === 'auth/email-already-in-use') msg = "El email ya está registrado.";
        if (error.code === 'auth/invalid-credential') msg = "Email o contraseña incorrectos.";
        if (error.code === 'auth/weak-password') msg = "La contraseña debe tener al menos 6 caracteres.";
        if (error.code === 'auth/network-request-failed') msg = "No se pudo conectar con Firebase. Comprueba tu conexión a Internet.";
        if (error.code === 'auth/operation-not-allowed') msg = "El acceso con correo y contraseña está desactivado en Firebase.";
        if (error.code === 'auth/unauthorized-domain') msg = "Firebase no autoriza el acceso desde esta dirección.";
        errorDiv.textContent = msg;
    } finally {
        submit.disabled = false;
    }
});

const authScreen = document.getElementById('auth-screen');
const authStatus = document.getElementById('auth-status');
const demoButton = document.getElementById('demo-btn');

demoButton.addEventListener('click', () => {
    isDemo = true;
    stopListeners();
    auth = { currentUser: { uid: 'demo' } };
    currentDate = new Date();
    const year = currentDate.getFullYear();
    const today = [
        year,
        String(currentDate.getMonth() + 1).padStart(2, '0'),
        String(currentDate.getDate()).padStart(2, '0')
    ].join('-');
    currentWorkerProfile = {
        id: 'demo',
        uid: 'demo',
        name: 'Funcionario de ejemplo',
        cycleStartDate: today,
        balances: { [year]: { V: 22, AP: 6 } }
    };
    workers = [currentWorkerProfile];
    document.getElementById('demo-banner').hidden = false;
    authScreen.classList.remove('active');
    renderWorkerList();
    renderCalendar();
});

window.logout = function() {
    if (isDemo) {
        location.reload();
        return;
    }
    signOut(auth);
};

async function connectAccount() {
    if (location.protocol === 'file:') {
        authStatus.textContent = 'Para iniciar sesión, abre TurnosApp desde su dirección web. Puedes ver los cambios en la vista de prueba.';
        return;
    }

    try {
        const [firebase, firestore, authentication] = await Promise.all([
            import('firebase/app'),
            import('firebase/firestore'),
            import('firebase/auth')
        ]);
        if (isDemo) return;

        ({ collection, onSnapshot, doc, setDoc, deleteDoc } = firestore);
        ({ signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } = authentication);
        const app = firebase.initializeApp(firebaseConfig);
        db = firestore.getFirestore(app);
        auth = authentication.getAuth(app);
        firestore.enableIndexedDbPersistence(db).catch(error => {
            console.warn('Persistencia local no disponible:', error);
        });

        authentication.onAuthStateChanged(auth, user => {
            if (isDemo) return;
            authStatus.textContent = '';
            document.getElementById('auth-form').hidden = false;
            document.getElementById('auth-toggle').hidden = false;
            authScreen.classList.toggle('active', !user);
            if (user) {
                init();
            } else {
                stopListeners();
            }
        });
    } catch (error) {
        if (isDemo) return;
        authStatus.textContent = 'No se pudo iniciar la conexión con Firebase. Puedes ver los cambios en la vista de prueba.';
        console.error('Error al iniciar Firebase:', error);
    }
}

window.openInfoModal = function(workerId, year) {
    const worker = workers.find(w => w.id === workerId);
    if (!worker) return;
    
    const { totals, used } = annualBalances(worker, year);
    const lines = [worker.name + ' · ' + year];
    for (const [code, label] of Object.entries(leaveLabels)) {
        lines.push(totals[code] == null ? label + ': cupo pendiente · utilizados ' + used[code]
            : label + ': utilizados ' + used[code] + ' de ' + totals[code] + ' · quedan ' + (totals[code] - used[code]));
    }
    document.getElementById('info-modal-content').textContent = lines.join('\n');
    document.getElementById('info-modal').classList.add('active');
};

window.closeInfoModal = function() {
    document.getElementById('info-modal').classList.remove('active');
};

window.deleteWorker = deleteWorker;
window.openWorkerModal = openWorkerModal;
window.closeWorkerModal = closeWorkerModal;
window.openLeaveModal = openLeaveModal;
window.closeLeaveModal = closeLeaveModal;
window.toggleHoursField = toggleHoursField;
window.prevMonth = prevMonth;
window.nextMonth = nextMonth;
window.goToToday = goToToday;
window.switchTab = switchTab;

connectAccount();
