(function () {
  'use strict';

  /**
   * SLOT-0 — NGUỒN DUY NHẤT cho lưới khung giờ ở frontend (song song với backend/src/utils/time-slots.js;
   * test hợp đồng `slot-grid.contract.test.js` khẳng định hai bản giống hệt nhau).
   * 6 khung × 90 phút: sáng 07:00, 08:30, 10:00; chiều 14:00, 15:30, 17:00. Máy chủ vẫn là nơi quyết định khung nào nhận lịch.
   */
  const SLOT_LENGTH_MINUTES = 90;
  const TIME_SLOTS = Object.freeze(['07:00', '08:30', '10:00', '14:00', '15:30', '17:00']);

  function hourOf(time) {
    return Number(String(time).split(':')[0]);
  }

  /** 'morning' (trước 12:00) hoặc 'afternoon'. */
  function periodOf(time) {
    return hourOf(time) < 12 ? 'morning' : 'afternoon';
  }

  /** Nhãn buổi: "Sáng" / "Chiều". */
  function periodLabel(time) {
    return periodOf(time) === 'morning' ? 'Sáng' : 'Chiều';
  }

  /** Các khung thuộc một buổi ('morning' | 'afternoon'), theo thứ tự lưới. */
  function slotsOfPeriod(period) {
    return TIME_SLOTS.filter((t) => periodOf(t) === period);
  }

  /** Giờ kết thúc khung (giờ mở + 90 phút), hoặc '' nếu không thuộc lưới. */
  function slotEnd(time) {
    if (!TIME_SLOTS.includes(time)) return '';
    const total = hourOf(time) * 60 + Number(String(time).split(':')[1]) + SLOT_LENGTH_MINUTES;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  window.TimeSlots = Object.freeze({ SLOT_LENGTH_MINUTES, TIME_SLOTS, periodOf, periodLabel, slotsOfPeriod, slotEnd });
})();
