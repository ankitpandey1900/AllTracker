// Logic for the main Tracker table - handling study hours, topics, and problem counts.

import { appState, getAllHourColumnLabels, getPhase, getColumnsForDay, getPhaseDayNumber } from '@/state/app-state';
import { NUMBER_FIELD_MAP } from '@/config/constants';
import { formatDate, formatDateCompact, formatDuration, getLocalIsoDate } from '@/utils/date.utils';
import { showToast } from '@/utils/dom.utils';
import { saveTrackerDataToStorage } from '@/services/data-bridge';
import type { TrackerDay, StudyCategory } from '@/types/tracker.types';
import { isRowEditable } from '@/services/integrity';
import { syncProfileBroadcast } from '@/features/profile/profile.manager';
import { escapeHtml } from '@/utils/security';

const SVGS = {
  file: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>`
};

function getHourAt(day: TrackerDay, idx: number): number {
  return (day.studyHours?.[idx] ?? 0) as number;
}

function parseTimeString(val: string): number {
  if (!val) return 0;
  val = val.trim().toLowerCase();
  
  // format: "90m"
  if (/^\d+m$/.test(val)) {
    return parseFloat((parseInt(val) / 60).toFixed(4));
  }
  
  // format: "1h 30m", "1h", "1h30"
  if (val.includes('h')) {
    const parts = val.split('h');
    const h = parseInt(parts[0]) || 0;
    const mStr = parts[1] ? parts[1].replace(/m/g, '').trim() : '0';
    const m = parseInt(mStr) || 0;
    return parseFloat((h + (m / 60)).toFixed(4));
  }
  
  // format: "1:30"
  if (val.includes(':')) {
    const parts = val.split(':');
    const h = parseInt(parts[0]) || 0;
    const m = parseInt(parts[1]) || 0;
    return parseFloat((h + (m / 60)).toFixed(4));
  }
  
  // format: "1 30"
  if (/^\d+\s+\d+$/.test(val)) {
    const parts = val.split(/\s+/);
    const h = parseInt(parts[0]) || 0;
    const m = parseInt(parts[1]) || 0;
    return parseFloat((h + (m / 60)).toFixed(4));
  }
  
  // format: standard decimal "1.5"
  return parseFloat(val) || 0;
}

function formatTimeInput(hoursDecimal: number): string {
  if (!hoursDecimal) return '';
  const h = Math.floor(hoursDecimal);
  const m = Math.round((hoursDecimal - h) * 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

function setHourAt(day: TrackerDay, idx: number, value: number): void {
  if (!Array.isArray(day.studyHours)) day.studyHours = [];
  day.studyHours[idx] = value;
}

function getTotalHours(day: TrackerDay): number {
  return Array.isArray(day.studyHours) ? day.studyHours.reduce((s, n) => s + (n || 0), 0) : 0;
}

// --- Building the Table ---

let currentPage = 1;
const PAGE_SIZE = 20;
let currentSearchTerm = '';
let currentFilterCompleted = false;
let currentFilterWithHours = false;

export function generateTable(resetPagination = false): void {
  const tbody = document.getElementById('tableBody');
  if (!tbody) return;

  if (resetPagination) currentPage = 1;

  const fullData = appState.trackerData;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // 1. Prepare Tomorrow string for clipping
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  const tomorrowStr = getLocalIsoDate(tomorrow);

  // 2. Filter & Sort the full dataset
  let filteredData = fullData
    .map((d, originalIdx) => ({ ...d, originalIdx }))
    .filter(d => d.date.split('T')[0] <= tomorrowStr)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  // 3. Apply Search & Active Filters (Deep Search Protocol)
  if (currentSearchTerm || currentFilterCompleted || currentFilterWithHours) {
    filteredData = filteredData.filter(dayData => {
      let matches = true;

      if (currentSearchTerm) {
        const phaseDay = getPhaseDayNumber(dayData.date, dayData.day);
        const dayMatch =
          phaseDay.toString().includes(currentSearchTerm) ||
          `d-${phaseDay}`.includes(currentSearchTerm) ||
          dayData.day.toString().includes(currentSearchTerm) ||
          `d-${dayData.day}`.includes(currentSearchTerm);
        const dateMatch = formatDate(new Date(dayData.date)).toLowerCase().includes(currentSearchTerm);
        const topicsMatch = (dayData.topics || '').toLowerCase().includes(currentSearchTerm);
        const projectMatch = (dayData.project || '').toLowerCase().includes(currentSearchTerm);
        if (!dayMatch && !dateMatch && !topicsMatch && !projectMatch) matches = false;
      }

      if (currentFilterCompleted && !dayData.completed) matches = false;
      if (currentFilterWithHours) {
        const totalHours = getTotalHours(dayData);
        if (totalHours === 0) matches = false;
      }

      return matches;
    });
  }

  // 4. Paginate
  const totalToShow = currentPage * PAGE_SIZE;
  const paginatedData = filteredData.slice(0, totalToShow);

  // Dynamically set headers based on the newest row visible in the table
  const topDayIndex = paginatedData.length > 0 ? paginatedData[0].day : 1;
  const topLabels = getAllHourColumnLabels(topDayIndex);
  const getPhaseKeyForDate = (dateStr: string, labelsStr: string): string => {
    const dateOnly = dateStr.split('T')[0];
    const range = appState.settings.customRanges?.find(r => dateOnly >= r.startDate && dateOnly <= r.endDate);
    return range ? `${range.id || ''}:${range.startDate}:${range.endDate}` : `unphased:${labelsStr}`;
  };

  const theadRow = document.querySelector('#trackerTable thead tr');
  if (theadRow) {
    theadRow.innerHTML = `
      <th><div class="th-content">Timeline</div></th>
      <th style="min-width: ${topLabels.length * 65}px;">
        <div class="hours-flex-header" style="display: flex; gap: 8px; width: 100%;">
          ${topLabels.map((l) => `<div style="flex: 1 1 0; min-width: 0; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${l} Hrs">${l}</div>`).join('')}
        </div>
      </th>
      <th><div class="th-content" title="Problems Solved">Problems Solved</div></th>
      <th><div class="th-content" title="Topics">Topics</div></th>
      <th><div class="th-content" title="Project Work">Project Work</div></th>
      <th class="action-cell"><div class="th-content">Done</div></th>
    `;
  }

  // Build rows
  let html = '';
  let currentLabelsStr = topLabels.join(',');
  let currentPhaseKey = paginatedData.length > 0 ? getPhaseKeyForDate(paginatedData[0].date, currentLabelsStr) : currentLabelsStr;

  paginatedData.forEach((day) => {
    const phase = getPhase(day.day);
    const isToday = day.date.split('T')[0] === getLocalIsoDate(today);
    const editable = isRowEditable(day.date);
    const dayLabels = getAllHourColumnLabels(day.day);
    const dayLabelsStr = dayLabels.join(',');
    const dayPhaseKey = getPhaseKeyForDate(day.date, dayLabelsStr);

    // Inject a sub-header when entering a different phase or category structure
    if (dayLabelsStr !== currentLabelsStr || dayPhaseKey !== currentPhaseKey) {
      currentLabelsStr = dayLabelsStr;
      currentPhaseKey = dayPhaseKey;

      // Determine the name of the phase we just entered (going backwards in time)
      const dayDateOnly = day.date.split('T')[0];
      let phaseName = 'Previous Phase';
      if (appState.settings.customRanges) {
        const range = appState.settings.customRanges.find(r => dayDateOnly >= r.startDate && dayDateOnly <= r.endDate);
        if (range && range.name) {
          phaseName = range.name;
        } else if (range) {
          // Fallback if unnamed but found
          const idx = appState.settings.customRanges.indexOf(range);
          phaseName = `Phase ${idx + 1}`;
        }
      }

      html += `
        <tr class="phase-sub-header" style="background: rgba(13, 22, 45, 0.6); border-top: 1px solid rgba(108, 135, 255, 0.2); border-bottom: 1px solid rgba(108, 135, 255, 0.2);">
          <th style="padding: 12px 6px; font-size: 0.6rem; color: #6c87ff; text-align: center;">${escapeHtml(phaseName)}</th>
          <th style="padding: 12px 6px; min-width: ${dayLabels.length * 65}px;">
            <div class="hours-flex-header" style="display: flex; gap: 8px; width: 100%;">
              ${dayLabels.map((l) => `<div style="flex: 1 1 0; min-width: 0; text-align: center; font-size: 0.65rem; color: #8e9fc6; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${l} Hrs">${l}</div>`).join('')}
            </div>
          </th>
          <th colspan="3"></th>
          <th class="action-cell" style="background: inherit; border: none;"></th>
        </tr>
      `;
    }

    let rowClass = phase;
    if (day.completed) rowClass += ' completed';
    if (day.restDay) rowClass += ' rest-day';
    if (isToday) rowClass += ' today';
    if (!editable) rowClass += ' locked-row';

    const phaseDay = getPhaseDayNumber(day.date, day.day);

    html += `
      <tr class="${rowClass}" data-day="${day.originalIdx}">
        <td class="timeline-cell">
          <div class="day-num">D-${phaseDay}</div>
          <div class="date-sub">${formatDateCompact(new Date(day.date))}</div>
          ${day.restDay
        ? (editable
          ? `<button class="btn-rest-day active" data-day="${day.originalIdx}" title="Unfreeze Streak">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 17.58A5 5 0 0 0 18 8.1V5a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v3.1a5 5 0 0 0-2 9.48V20a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2.42z"/><circle cx="12" cy="13" r="2"/></svg>
                  <span>Frozen</span>
                 </button>`
          : `<div class="rest-day-badge" title="Streak Frozen">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 17.58A5 5 0 0 0 18 8.1V5a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v3.1a5 5 0 0 0-2 9.48V20a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2.42z"/><circle cx="12" cy="13" r="2"/></svg>
                  <span>Frozen</span>
                 </div>`)
        : (editable
          ? `<button class="btn-rest-day" data-day="${day.originalIdx}" title="Streak Freeze / Rest Day">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 17.58A5 5 0 0 0 18 8.1V5a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v3.1a5 5 0 0 0-2 9.48V20a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2.42z"/><circle cx="12" cy="13" r="2"/></svg>
                  <span>Freeze</span>
                 </button>`
          : '<span class="lock-sub">🔒</span>')
      }
        </td>
        <td style="padding: 4px 6px;">
          <div class="hours-flex-row" style="display: flex; gap: 8px; width: 100%;">
            ${dayLabels.length > 0
        ? dayLabels.map((_label: string, ci: number) => {
          const v = getHourAt(day, ci);
          const displayVal = formatDuration(v);
          return `
                <div class="hour-cell-wrapper" style="flex: 1 1 0; min-width: 0;">
                  <input type="text" class="cell-input hour-input" data-col="${ci}" value="${v > 0 ? formatTimeInput(v) : ''}" placeholder="0h 0m" ${(!editable || day.restDay) ? 'disabled' : ''} style="width: 100%;">
                  <span class="duration-hint">${displayVal}</span>
                </div>`;
        }).join('')
        : `<div class="no-cat-warning" style="flex: 1 1 0; text-align: center; color: #ef4444; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 1px; font-weight: 800;">No Phase Defined</div>`
      }
          </div>
        </td>
        <td><input type="number" class="cell-input topics-solved" value="${day.problemsSolved}" min="0" step="1" ${(!editable || day.restDay) ? 'disabled' : ''}></td>
        <td>
          <div class="topics-cell" style="display: flex; justify-content: center; align-items: center; height: 100%;">
            <button class="cell-note-btn topics-btn ${day.topics ? 'has-note' : ''}" data-day="${day.originalIdx}" title="View/Edit Topics">
              ${SVGS.file}
            </button>
          </div>
        </td>
        <td>
          <div class="topics-cell" style="display: flex; justify-content: center; align-items: center; height: 100%;">
            <button class="cell-note-btn project-btn ${day.project ? 'has-note' : ''}" data-day="${day.originalIdx}" title="View/Edit Project Work">
              ${SVGS.file}
            </button>
          </div>
        </td>
        <td class="action-cell">
          <div class="row-actions">
            <label class="checkbox-container" title="Mark as Completed">
              <input type="checkbox" class="completed-check" ${day.completed ? 'checked' : ''} ${(!editable || day.restDay) ? 'disabled' : ''}>
              <span class="checkmark"></span>
            </label>
          </div>
        </td>
      </tr>
    `;
  });

  // Load More Button
  if (totalToShow < filteredData.length) {
    const colCount = 6;
    html += `
      <tr class="load-more-row">
        <td colspan="${colCount}" style="text-align: center; padding: 20px;">
          <button id="loadMoreTrackerBtn" class="btn-secondary" style="width: 200px; margin: 0 auto; display: block;">Load Previous Results</button>
        </td>
      </tr>
    `;
  }

  if (filteredData.length === 0) {
    const colCount = 6;
    const msg = (currentSearchTerm || currentFilterCompleted || currentFilterWithHours)
      ? 'No matching logs found for your search criteria.'
      : 'No tracker data found. Your daily combat log will appear here.';
    html = `<tr><td colspan="${colCount}" style="text-align: center; padding: 40px; color: var(--text-secondary); font-style: italic;">${msg}</td></tr>`;
  }

  requestAnimationFrame(() => {
    tbody.innerHTML = html;
    attachInputListeners();

    document.getElementById('loadMoreTrackerBtn')?.addEventListener('click', () => {
      currentPage++;
      generateTable();
    });
  });
}

// --- Listening for Changes ---

function attachInputListeners(): void {
  const tbody = document.getElementById('tableBody');
  if (!tbody) return;

  // Standard inputs
  tbody.querySelectorAll<HTMLInputElement>('.hour-input, input[type="number"]').forEach((input) => {
    input.addEventListener('change', handleNumberInput);
    // Live hint: show "1h 30m" as they type so they know it's working
    input.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      const hint = el.nextElementSibling as HTMLElement;
      if (hint && el.classList.contains('hour-input')) {
        const val = parseTimeString(el.value);
        hint.textContent = formatDuration(val);
      }
    });
  }); // <-- FIXED CLOSING BRACKET HERE

  // Handle Note Modal
  const trackerNoteModal = document.getElementById('trackerNoteModal');
  const trackerNoteTextarea = document.getElementById('trackerNoteTextarea') as HTMLTextAreaElement;
  const trackerNoteTitle = document.getElementById('trackerNoteModalTitle');
  const closeTrackerNoteBtn = document.getElementById('closeTrackerNoteBtn');
  const saveTrackerNoteBtn = document.getElementById('saveTrackerNoteBtn');

  if (trackerNoteModal && !(trackerNoteModal as any)._initialized) {
    (trackerNoteModal as any)._initialized = true;
    
    const closeNoteModal = () => {
      trackerNoteModal.classList.remove('active');
      (window as any).activeTrackerNoteRow = null;
      (window as any).activeTrackerNoteType = null;
    };

    closeTrackerNoteBtn?.addEventListener('click', closeNoteModal);
    trackerNoteModal.addEventListener('click', (e) => {
      if (e.target === trackerNoteModal) closeNoteModal();
    });

    saveTrackerNoteBtn?.addEventListener('click', () => {
      const rowIdx = (window as any).activeTrackerNoteRow;
      const type = (window as any).activeTrackerNoteType;
      if (rowIdx !== null && type && trackerNoteTextarea) {
        const val = trackerNoteTextarea.value;
        if (type === 'topics') {
          appState.trackerData[rowIdx].topics = val;
        } else {
          appState.trackerData[rowIdx].project = val;
        }
        saveTrackerDataToStorage(appState.trackerData);
        syncProfileBroadcast();
        generateTable();
      }
      closeNoteModal();
    });
  }

  // Attach click to buttons
  tbody.querySelectorAll<HTMLButtonElement>('.topics-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-day') || '-1');
      if (idx < 0) return;
      (window as any).activeTrackerNoteRow = idx;
      (window as any).activeTrackerNoteType = 'topics';
      if (trackerNoteTitle) trackerNoteTitle.textContent = 'Topics';
      if (trackerNoteTextarea) {
        trackerNoteTextarea.value = appState.trackerData[idx].topics || '';
        if (trackerNoteModal) trackerNoteModal.classList.add('active');
        trackerNoteTextarea.focus();
      }
    });
  });

  tbody.querySelectorAll<HTMLButtonElement>('.project-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-day') || '-1');
      if (idx < 0) return;
      (window as any).activeTrackerNoteRow = idx;
      (window as any).activeTrackerNoteType = 'project';
      if (trackerNoteTitle) trackerNoteTitle.textContent = 'Project Work';
      if (trackerNoteTextarea) {
        trackerNoteTextarea.value = appState.trackerData[idx].project || '';
        if (trackerNoteModal) trackerNoteModal.classList.add('active');
        trackerNoteTextarea.focus();
      }
    });
  });

  // Checkbox inputs (completed)
  tbody.querySelectorAll<HTMLInputElement>('.completed-check').forEach((input) => {
    input.addEventListener('change', handleCheckboxInput);
  });

  // Rest day buttons
  tbody.querySelectorAll<HTMLButtonElement>('.btn-rest-day').forEach((btn) => {
    btn.addEventListener('click', handleRestDayToggle);
  });
}

function getRowIndex(input: HTMLElement): number {
  const row = input.closest('tr');
  return row ? parseInt(row.getAttribute('data-day') || '-1') : -1;
}

function handleNumberInput(e: Event): void {
  const input = e.target as HTMLInputElement;
  const idx = getRowIndex(input);
  if (idx < 0) return;

  const day = appState.trackerData[idx];

  // Study hour logic (handling the multiple columns)
  const colIdxStr = input.getAttribute('data-col');
  if (colIdxStr !== null) {
    const colIdx = parseInt(colIdxStr);
    const newVal = parseTimeString(input.value);

    // Day only has 24h - block anything impossible
    const otherHours = (day.studyHours || []).reduce((s, h, i) => s + (i === colIdx ? 0 : (h || 0)), 0);

    if (otherHours + newVal > 24) {
      showToast('Illegal timeline: Total hours for one day cannot exceed 24.', 'error');
      const oldVal = day.studyHours?.[colIdx] || 0;
      input.value = oldVal > 0 ? formatTimeInput(oldVal) : '';
      return;
    }

    setHourAt(day, colIdx, newVal);

    // Update the UI hint immediately
    const hint = input.nextElementSibling as HTMLElement;
    if (hint) hint.textContent = formatDuration(newVal);

    saveTrackerDataToStorage(appState.trackerData);
    syncProfileBroadcast();

    // Sync dashboard metrics
    import('@/features/dashboard/dashboard').then(m => m.updateDashboard());
    return;
  }

  // Handle generic fields (Problems Solved, etc)
  for (const [className, field] of Object.entries(NUMBER_FIELD_MAP)) {
    if (input.classList.contains(className)) {
      (appState.trackerData[idx] as any)[field] = parseFloat(input.value) || 0;
      break;
    }
  }

  saveTrackerDataToStorage(appState.trackerData);
  syncProfileBroadcast();

  // Sync dashboard metrics immediately (e.g. Problems Solved, Total stats)
  import('@/features/dashboard/dashboard').then(m => m.updateDashboard());
}


function handleCheckboxInput(e: Event): void {
  const input = e.target as HTMLInputElement;
  const idx = getRowIndex(input);
  if (idx < 0) return;

  const day = appState.trackerData[idx];
  const totalHours = getTotalHours(day);

  if (input.checked && totalHours === 0) {
    showToast('Please enter at least some study hours before marking as completed.', 'warning');
    input.checked = false;
    return;
  }

  day.completed = input.checked;
  saveTrackerDataToStorage(appState.trackerData);
  syncProfileBroadcast();

  // Update row styling
  const row = input.closest('tr');
  if (row) {
    row.classList.toggle('completed', input.checked);
  }
}

function handleRestDayToggle(e: Event): void {
  const target = e.currentTarget as HTMLElement;
  const btn = target.closest('.btn-rest-day') as HTMLButtonElement;
  const idx = parseInt(btn.getAttribute('data-day') || '-1');
  if (idx < 0) return;

  const day = appState.trackerData[idx];

  // Validation: Only 4 rest days allowed in a rolling 30-day window
  if (!day.restDay) {
    const targetDate = new Date(day.date);
    const thirtyDaysAgo = new Date(targetDate);
    thirtyDaysAgo.setDate(targetDate.getDate() - 30);

    const count = appState.trackerData.filter(d => {
      const dDate = new Date(d.date);
      return d.restDay && dDate >= thirtyDaysAgo && dDate <= targetDate;
    }).length;

    if (count >= 4) {
      showToast('Integrity Alert: Maximum 4 legacy freezes allowed per 30-day cycle.', 'error');
      return;
    }
  }

  day.restDay = !day.restDay;

  if (day.restDay) {
    day.completed = false; // Cannot be both completed and rest
  }

  saveTrackerDataToStorage(appState.trackerData);
  generateTable(); // Refresh to update visuals
  syncProfileBroadcast();

  // Also update dashboard to refresh streak
  import('@/features/dashboard/dashboard').then(m => m.updateDashboard());
}

// --- Table Search and Filters ---

export function setupTableSearch(): void {
  const searchInput = document.getElementById('tableSearch') as HTMLInputElement;
  const filterCompleted = document.getElementById('filterCompleted') as HTMLInputElement;
  const filterWithHours = document.getElementById('filterWithHours') as HTMLInputElement;

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      currentSearchTerm = searchInput.value.toLowerCase();
      generateTable(true);
    });
  }

  if (filterCompleted) {
    filterCompleted.addEventListener('change', () => {
      currentFilterCompleted = filterCompleted.checked;
      generateTable(true);
    });
  }

  if (filterWithHours) {
    filterWithHours.addEventListener('change', () => {
      currentFilterWithHours = filterWithHours.checked;
      generateTable(true);
    });
  }
}


/**
 * 🛰️ DATA RECONCILIATION ENGINE
 * 
 * Adjusts the local appState.trackerData when a session is mutated (edit/delete).
 * This ensures that the HUD metrics, XP, and grid always stay in absolute sync 
 * with the cloud session logs.
 */
export async function adjustTrackerDataForSessionDelta(
  dateStr: string,
  subject: string,
  deltaHours: number,
  absoluteHours?: number,
  silent: boolean = false
): Promise<void> {
  const data = appState.trackerData;
  if (!data || data.length === 0) return;

  const isoDate = dateStr.split('T')[0];
  const day = data.find(d => d.date.startsWith(isoDate));
  if (!day) return;

  const dayCols = getColumnsForDay(day.day);
  const colIdx = dayCols.findIndex((c: StudyCategory) => c.name.trim().toLowerCase() === subject.trim().toLowerCase());

  if (colIdx === -1) return;

  const currentVal = getHourAt(day, colIdx);

  let newVal: number;
  if (typeof absoluteHours === 'number') {
    newVal = Math.max(currentVal, absoluteHours);
  } else {
    newVal = Math.max(0, currentVal + deltaHours);
  }

  if (newVal === currentVal) return;

  setHourAt(day, colIdx, newVal);

  const totalHours = getTotalHours(day);
  const totalTarget = dayCols.reduce((acc: number, c: StudyCategory) => acc + (c.target || 0), 0);
  day.completed = totalHours >= totalTarget && totalHours > 0;

  await saveTrackerDataToStorage(data);

  if (!silent) {
    syncProfileBroadcast();
  }
}
