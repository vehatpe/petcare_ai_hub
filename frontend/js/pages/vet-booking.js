/**
 * PetCare AI Hub - Vet Booking Exam Page
 */
(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", () => {
    const user = AuthService.currentUser();
    if (!user || user.role !== "vet") return;
    if (user.mustChangePassword) {
      window.location.replace("change-password.html");
      return;
    }

    const esc = Fmt.esc;
    const rootEl = document.getElementById("vetBookingRoot");
    const params = new URLSearchParams(window.location.search);
    const bookingId = params.get("id");

    if (!bookingId) {
      renderNotFound();
      return;
    }

    function renderNotFound() {
      rootEl.innerHTML = `
        <section class="panel">
          <div class="panel-body">
            <div class="empty-state">
              <h3>Không tìm thấy lịch</h3>
              <p>Lịch khám không tồn tại hoặc không được phân công cho bạn.</p>
              <a class="btn btn-primary" href="vet-bookings.html">Quay lại danh sách</a>
            </div>
          </div>
        </section>`;
    }

    function todayVnIso() {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Ho_Chi_Minh",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
    }

    function statusMeta(status) {
      return (
        (window.BookingService && BookingService.STATUS[status]) || {
          label: status || "Chờ xử lý",
          badge: "badge-warning",
        }
      );
    }

    function sourceBadge(source) {
      return source === "clinic"
        ? '<span class="badge badge-info">Cơ sở ghi</span>'
        : '<span class="badge badge-cream">Chủ nuôi nhập</span>';
    }

    function renderPetProfile(pet, petDeleted, { weights = [], temperatures = [] } = {}) {
      if (petDeleted) {
        return `
          <div class="alert alert-warning" role="status">
            <strong>Thú cưng đã bị xóa</strong> — Không thể ghi nhận bệnh án hoặc tiêm chủng mới cho lịch này.
          </div>`;
      }
      if (!pet) {
        return '<p class="text-muted">Không có thông tin thú cưng.</p>';
      }
      const speciesLabel =
        pet.species && window.PetService && PetService.speciesLabel
          ? PetService.speciesLabel(pet.species)
          : pet.species || "Chưa cập nhật";
      const latestW = weights.length ? weights[weights.length - 1] : null;
      const latestT = temperatures.length ? temperatures[temperatures.length - 1] : null;
      const weightDisplay = latestW
        ? `${esc(Fmt.kg(latestW.weightKg))} (${esc(latestW.measuredOn ? Fmt.dateLong(latestW.measuredOn) : "")}) ${sourceBadge(latestW.source)}`
        : (pet.weightKg != null ? esc(Fmt.kg(pet.weightKg)) : "Chưa cập nhật");
      const tempDisplay = latestT
        ? `${esc(formatTemp(latestT.temperatureC))} (${esc(latestT.measuredOn ? Fmt.dateLong(latestT.measuredOn) : "")}) ${sourceBadge(latestT.source)}`
        : "Chưa có số đo";
      return `
        <dl class="detail-grid">
          <div><dt>Tên thú cưng</dt><dd>${esc(pet.name || "Chưa cập nhật")}</dd></div>
          <div><dt>Loài</dt><dd>${esc(speciesLabel)}</dd></div>
          <div><dt>Giống</dt><dd>${esc(pet.breed || "Chưa cập nhật")}</dd></div>
          <div><dt>Cân nặng gần nhất</dt><dd>${weightDisplay}</dd></div>
          <div><dt>Nhiệt độ gần nhất</dt><dd>${tempDisplay}</dd></div>
          <div><dt>Lưu ý sức khỏe chủ nuôi ghi</dt><dd>${esc(pet.conditions || "Không có")}</dd></div>
        </dl>`;
    }

    function renderOwnerHealthSnapshot(pet, petDeleted, { weights = [], temperatures = [], vaccinations = [] } = {}) {
      if (petDeleted || !pet) return "";
      const recentWeights = weights.slice(-5).reverse();
      const recentTemps = temperatures.slice(-3).reverse();
      const recentVax = vaccinations.slice(0, 5);
      const hasAny = Boolean(pet.conditions) || recentWeights.length > 0 || recentTemps.length > 0 || recentVax.length > 0;
      const vaxStatusLabel = { ok: "Còn hạn", "due-soon": "Sắp đến hạn", overdue: "Quá hạn", recorded: "Đã ghi nhận" };
      return `
        <section class="panel" id="petHealthSnapshotPanel" aria-label="Thông số sức khỏe trước khi khám">
          <div class="panel-header"><h2>Thông số sức khỏe đã ghi nhận (chủ nuôi &amp; cơ sở)</h2></div>
          <div class="panel-body">
            ${!hasAny
              ? '<p class="text-muted">Chủ nuôi và cơ sở chưa ghi nhận thông số sức khỏe nào trước lượt khám này.</p>'
              : `
                ${pet.conditions ? `<p><strong>Lưu ý sức khỏe chủ nuôi khai báo:</strong> ${esc(pet.conditions)}</p>` : ""}
                ${recentWeights.length ? `
                  <p><strong>Cân nặng gần đây:</strong></p>
                  <ul class="history-list">
                    ${recentWeights.map((w) => `
                      <li class="history-item">
                        <span>${esc(w.measuredOn ? Fmt.dateLong(w.measuredOn) : "")}</span>:
                        <strong>${esc(Fmt.kg(w.weightKg))}</strong>
                        ${sourceBadge(w.source)}
                      </li>`).join("")}
                  </ul>` : ""}
                ${recentTemps.length ? `
                  <p><strong>Nhiệt độ gần đây:</strong></p>
                  <ul class="history-list">
                    ${recentTemps.map((t) => `
                      <li class="history-item">
                        <span>${esc(t.measuredOn ? Fmt.dateLong(t.measuredOn) : "")}</span>:
                        <strong>${esc(formatTemp(t.temperatureC))}</strong>
                        ${sourceBadge(t.source)}
                      </li>`).join("")}
                  </ul>` : ""}
                ${recentVax.length ? `
                  <p><strong>Tiêm chủng gần đây:</strong></p>
                  <ul class="history-list">
                    ${recentVax.map((v) => `
                      <li class="history-item">
                        <strong>${esc(v.vaccineName)}</strong> · ${esc(v.administeredOn ? Fmt.dateLong(v.administeredOn) : "")}
                        ${v.status && vaxStatusLabel[v.status] ? ` · <span>${esc(vaxStatusLabel[v.status])}</span>` : ""}
                        ${sourceBadge(v.source)}
                      </li>`).join("")}
                  </ul>` : ""}
              `}
          </div>
        </section>`;
    }

    function renderMedicalHistory(records) {
      if (!records || !records.length) {
        return '<p class="text-muted">Chưa có lịch sử bệnh án.</p>';
      }
      return `
        <ul class="history-list">
          ${records
            .map(
              (r) => `
            <li class="history-item">
              <p class="history-date">${esc(r.visitDate ? Fmt.dateLong(r.visitDate) : "")}</p>
              <p><strong>S:</strong> ${esc(r.subjective)}</p>
              <p><strong>O:</strong> ${esc(r.objective)}</p>
              <p><strong>A:</strong> ${esc(r.assessment)}</p>
              <p><strong>P:</strong> ${esc(r.plan)}</p>
              ${r.nextVisitDate ? `<p><strong>Ngày tái khám:</strong> ${esc(Fmt.dateShort(r.nextVisitDate))}</p>` : ''}
              ${renderAddenda(r)}
            </li>`,
            )
            .join("")}
        </ul>`;
    }

    function renderVaccinationHistory(vaccinations) {
      if (!vaccinations || !vaccinations.length) {
        return '<p class="text-muted">Chưa có lịch sử tiêm chủng.</p>';
      }
      return `
        <ul class="history-list" id="vaccinationHistoryList">
          ${vaccinations
            .map(
              (v) => `
            <li class="history-item">
              <p><strong>${esc(v.vaccineName)}</strong> · Ngày tiêm: ${esc(v.administeredOn ? Fmt.dateLong(v.administeredOn) : "")} ${sourceBadge(v.source)}</p>
              <p class="text-muted">
                ${v.nextDueOn ? `Nhắc lại: ${esc(Fmt.dateLong(v.nextDueOn))} · ` : ""}
                ${v.batchNo ? `Số lô: ${esc(v.batchNo)} · ` : ""}
                ${v.providerName ? `Cơ sở: ${esc(v.providerName)}` : ""}
              </p>
            </li>`,
            )
            .join("")}
        </ul>`;
    }

    function formatTemp(c) {
      const n = Number(c);
      return Number.isFinite(n) ? `${n.toFixed(1).replace(".", ",")} °C` : "";
    }

    function renderWeightHistory(weights) {
      if (!weights || !weights.length) {
        return '<p class="text-muted">Chưa có lịch sử cân nặng.</p>';
      }
      return `
        <ul class="history-list" id="weightHistoryList">
          ${weights
            .slice(-5)
            .reverse()
            .map(
              (w) => `
            <li class="history-item">
              <span>${esc(w.measuredOn ? Fmt.dateLong(w.measuredOn) : "")}</span>:
              <strong>${esc(Fmt.kg(w.weightKg))}</strong>
              ${sourceBadge(w.source)}
            </li>`,
            )
            .join("")}
        </ul>`;
    }

    function renderTemperatureHistory(temperatures) {
      if (!temperatures || !temperatures.length) {
        return '<p class="text-muted">Chưa có lịch sử nhiệt độ.</p>';
      }
      return `
        <ul class="history-list" id="temperatureHistoryList">
          ${temperatures
            .slice(-5)
            .reverse()
            .map(
              (t) => `
            <li class="history-item">
              <span>${esc(t.measuredOn ? Fmt.dateLong(t.measuredOn) : "")}</span>:
              <strong>${esc(formatTemp(t.temperatureC))}</strong>
            </li>`,
            )
            .join("")}
        </ul>`;
    }

    function renderAddenda(record) {
      return (record.addenda || []).map((a) => `
        <p class="text-muted"><strong>Đính chính</strong> · ${esc(a.vetName || '')} · ${esc(new Date(a.createdAt).toLocaleString('vi-VN'))}<br>
        Lý do: ${esc(a.reason)}<br>${esc(a.content)}</p>`).join('');
    }

    function renderVitalsSection(booking, petDeleted) {
      if (petDeleted) return "";
      const canWrite =
        booking.status === "confirmed" || booking.status === "completed";
      if (!canWrite) {
        const reasonMap = {
          pending: "Lịch hẹn đang chờ xác nhận nên chưa thể ghi chỉ số sức khỏe.",
          cancelled: "Lịch hẹn đã hủy nên không thể ghi chỉ số sức khỏe.",
          no_show: "Khách vắng mặt nên không thể ghi chỉ số sức khỏe.",
        };
        return `
          <section class="panel" aria-label="Ghi nhận cân nặng và nhiệt độ">
            <div class="panel-header"><h2>Ghi nhận cân nặng &amp; nhiệt độ</h2></div>
            <div class="panel-body">
              <p class="text-muted">${esc(reasonMap[booking.status] || "Trạng thái lịch hiện tại không cho phép ghi chỉ số sức khỏe.")}</p>
            </div>
          </section>`;
      }

      return `
        <section class="panel" aria-label="Ghi nhận cân nặng và nhiệt độ">
          <div class="panel-header"><h2>Ghi nhận cân nặng &amp; nhiệt độ</h2></div>
          <div class="panel-body">
            <form id="vitalsForm" novalidate>
              <div class="form-alert form-alert-error" id="vitFormAlert" role="alert" hidden></div>
              <div class="form-group">
                <label for="vit_weightKg">Cân nặng (kg)</label>
                <input type="number" id="vit_weightKg" name="weightKg" class="form-control" inputmode="decimal" step="0.001" min="0.005" max="150" placeholder="Ví dụ: 8.5">
                <div class="form-error" id="vit_weightKg_err" role="alert"></div>
              </div>
              <div class="form-group">
                <label for="vit_temperatureC">Nhiệt độ cơ thể (°C)</label>
                <input type="number" id="vit_temperatureC" name="temperatureC" class="form-control" inputmode="decimal" step="0.1" min="30" max="45" placeholder="Ví dụ: 38.5">
                <div class="form-error" id="vit_temperatureC_err" role="alert"></div>
              </div>
              <div class="form-group">
                <label for="vit_measuredOn">Ngày đo</label>
                <input type="date" id="vit_measuredOn" name="measuredOn" class="form-control" max="${esc(todayVnIso())}" value="${esc(todayVnIso())}">
                <div class="form-error" id="vit_measuredOn_err" role="alert"></div>
              </div>
              <p class="form-hint">Có thể nhập một trong hai hoặc cả cân nặng và nhiệt độ. Cân nặng sẽ cập nhật vào biểu đồ sức khỏe của chủ nuôi.</p>
              <button type="submit" class="btn btn-primary" id="vitSubmitBtn">Lưu chỉ số</button>
            </form>
          </div>
        </section>`;
    }

    function renderMedicalRecordSection(booking, existingMr, petDeleted) {
      if (petDeleted) return "";

      if (existingMr) {
        return `
          <section class="panel" aria-label="Bệnh án đã ghi">
            <div class="panel-header"><h2>Bệnh án đã ghi (Chỉ đọc)</h2></div>
            <div class="panel-body">
              <p class="text-muted">Ngày khám: ${esc(existingMr.visitDate ? Fmt.dateLong(existingMr.visitDate) : "")}</p>
              <p><strong>Triệu chứng chủ nuôi mô tả (S):</strong> ${esc(existingMr.subjective)}</p>
              <p><strong>Khám lâm sàng (O):</strong> ${esc(existingMr.objective)}</p>
              <p><strong>Đánh giá (A):</strong> ${esc(existingMr.assessment)}</p>
              <p><strong>Kế hoạch (P):</strong> ${esc(existingMr.plan)}</p>
              ${existingMr.nextVisitDate ? `<p><strong>Ngày tái khám:</strong> ${esc(Fmt.dateLong(existingMr.nextVisitDate))}</p>` : ''}
              ${renderAddenda(existingMr)}
              <form id="addendumForm">
                <div class="form-group"><label for="ad_reason">Lý do đính chính</label>
                  <input id="ad_reason" name="reason" class="form-control" maxlength="300" required></div>
                <div class="form-group"><label for="ad_content">Nội dung đúng / bổ sung</label>
                  <textarea id="ad_content" name="content" class="form-control" rows="3" maxlength="2000" required></textarea></div>
                <button type="submit" class="btn btn-secondary">Thêm đính chính</button>
              </form>
            </div>
          </section>`;
      }

      const canWrite =
        booking.status === "confirmed" || booking.status === "completed";
      if (!canWrite) {
        const reasonMap = {
          pending: "Lịch hẹn đang chờ xác nhận nên chưa thể ghi bệnh án.",
          cancelled: "Lịch hẹn đã hủy nên không thể ghi bệnh án.",
          no_show: "Khách vắng mặt nên không thể ghi bệnh án.",
        };
        return `
          <section class="panel" aria-label="Ghi bệnh án">
            <div class="panel-header"><h2>Ghi bệnh án</h2></div>
            <div class="panel-body">
              <p class="text-muted">${esc(reasonMap[booking.status] || "Trạng thái lịch hiện tại không cho phép ghi bệnh án.")}</p>
            </div>
          </section>`;
      }

      const fields = [
        { name: "subjective", label: "Triệu chứng chủ nuôi mô tả (S)" },
        { name: "objective", label: "Khám lâm sàng (O)" },
        { name: "assessment", label: "Đánh giá (A)" },
        { name: "plan", label: "Kế hoạch (P)" },
      ];

      return `
        <section class="panel" aria-label="Ghi bệnh án">
          <div class="panel-header"><h2>Ghi bệnh án</h2></div>
          <div class="panel-body">
            <form id="medicalRecordForm" novalidate>
              <div class="form-alert form-alert-error" id="mrFormAlert" role="alert" hidden></div>
              ${fields
                .map(
                  (f) => `
                <div class="form-group">
                  <label for="mr_${f.name}">${esc(f.label)} <span class="required">*</span></label>
                  <textarea id="mr_${f.name}" name="${f.name}" class="form-control" rows="3" maxlength="2000" required></textarea>
                  <div class="form-hint" id="mr_${f.name}_count">0 / 2000</div>
                  <div class="form-error" id="mr_${f.name}_err"></div>
                </div>`,
                )
                .join("")}
              <div class="form-group">
                <label for="mr_nextVisitDate">Ngày tái khám (nếu cần)</label>
                <input type="date" id="mr_nextVisitDate" name="nextVisitDate" class="form-control" min="${esc(String(booking.date || Fmt.todayIso()).slice(0, 10))}" max="${esc(new Date(new Date(String(booking.date || Fmt.todayIso()).slice(0, 10) + 'T00:00:00Z').getTime() + 366 * 86400000).toISOString().slice(0, 10))}">
                <div class="form-error" id="mr_nextVisitDate_err" role="alert"></div>
              </div>
              <button type="submit" class="btn btn-primary" id="mrSubmitBtn">Lưu bệnh án</button>
            </form>
          </div>
        </section>`;
    }

    function renderVaccinationSection(booking, petDeleted) {
      if (petDeleted) return "";
      const canWrite =
        booking.status === "confirmed" || booking.status === "completed";
      if (!canWrite) return "";

      return `
        <section class="panel" aria-label="Ghi nhận tiêm chủng">
          <div class="panel-header"><h2>Ghi nhận tiêm chủng</h2></div>
          <div class="panel-body">
            <form id="vaccinationForm" novalidate>
              <div class="form-alert form-alert-error" id="vacFormAlert" role="alert" hidden></div>
              <div class="form-group">
                <label for="vac_vaccineName">Tên vắc-xin <span class="required">*</span></label>
                <input type="text" id="vac_vaccineName" name="vaccineName" class="form-control" maxlength="80" required>
                <div class="form-hint" id="vac_vaccineName_count">0 / 80</div>
                <div class="form-error" id="vac_vaccineName_err"></div>
              </div>
              <div class="form-group">
                <label for="vac_administeredOn">Ngày tiêm <span class="required">*</span></label>
                <input type="date" id="vac_administeredOn" name="administeredOn" class="form-control" value="${esc(todayVnIso())}" required>
                <div class="form-error" id="vac_administeredOn_err"></div>
              </div>
              <div class="form-group">
                <label for="vac_nextDueOn">Ngày tiêm nhắc lại (tùy chọn)</label>
                <input type="date" id="vac_nextDueOn" name="nextDueOn" class="form-control">
                <div class="form-error" id="vac_nextDueOn_err"></div>
              </div>
              <div class="form-group">
                <label for="vac_batchNo">Số lô (tùy chọn)</label>
                <input type="text" id="vac_batchNo" name="batchNo" class="form-control" maxlength="40">
                <div class="form-hint" id="vac_batchNo_count">0 / 40</div>
                <div class="form-error" id="vac_batchNo_err"></div>
              </div>
              <button type="submit" class="btn btn-outline" id="vacSubmitBtn">Thêm mũi tiêm</button>
            </form>
          </div>
        </section>`;
    }

    function bindCounters(form, names, maxMap) {
      names.forEach((name) => {
        const input = form.querySelector(`[name="${name}"]`);
        const countEl = form.querySelector(
          `#${form.id === "medicalRecordForm" ? "mr" : "vac"}_${name}_count`,
        );
        if (!input || !countEl) return;
        input.addEventListener("input", () => {
          countEl.textContent = `${input.value.length} / ${maxMap[name]}`;
        });
      });
    }

    function isBookingInFuture(booking) {
      if (
        !booking ||
        booking.status !== "confirmed" ||
        !booking.date ||
        !booking.time
      )
        return false;
      const d = Fmt.parseDate(booking.date);
      const m = /^(\d{2}):(\d{2})/.exec(String(booking.time));
      if (!d || !m) return false;
      d.setHours(Number(m[1]), Number(m[2]), 0, 0);
      return d.getTime() > Date.now();
    }

    function showFormAlert(id, message) {
      const el = document.getElementById(id);
      if (!el) return;
      if (message) {
        el.textContent = message;
        el.hidden = false;
      } else {
        el.textContent = "";
        el.hidden = true;
      }
    }

    function showFieldErrors(prefix, errors) {
      document
        .querySelectorAll(`[id^="${prefix}_"][id$="_err"]`)
        .forEach((el) => {
          el.textContent = "";
        });
      if (!errors) return;
      Object.keys(errors).forEach((k) => {
        const errEl = document.getElementById(`${prefix}_${k}_err`);
        if (errEl) errEl.textContent = errors[k];
      });
    }

    function renderDetail(data) {
      const booking = data.booking || data;
      const pet = data.pet || null;
      const petDeleted = Boolean(data.petDeleted);
      const medicalRecords = Array.isArray(data.medicalRecords)
        ? data.medicalRecords
        : [];
      const vaccinations = Array.isArray(data.vaccinations)
        ? data.vaccinations
        : [];
      const weights = Array.isArray(data.weights) ? data.weights : [];
      const temperatures = Array.isArray(data.temperatures)
        ? data.temperatures
        : [];
      const existingMr =
        data.bookingMedicalRecord ||
        data.medicalRecord ||
        medicalRecords.find((m) => m.bookingId === booking.id) ||
        null;
      const st = statusMeta(booking.status);

      rootEl.innerHTML = `
        <section class="panel" aria-label="Thông tin lịch hẹn">
          <div class="panel-header">
            <h2>${esc(booking.serviceName || "Dịch vụ khám")}</h2>
            <span class="badge ${st.badge}">${esc(st.label)}</span>
          </div>
          <div class="panel-body">
            <p class="booking-meta">Ngày hẹn: ${esc(booking.date ? Fmt.dateLong(booking.date) : "")} lúc ${esc(booking.time || "")}</p>
            <p class="booking-meta">Chủ nuôi: ${esc(booking.customerName || "—")}</p>
            ${booking.notes ? `<p class="booking-meta">Ghi chú: ${esc(booking.notes)}</p>` : ""}
            ${
              booking.status === "confirmed"
                ? booking.awaitingClose
                  ? `<div class="booking-actions"><button type="button" class="btn btn-primary" data-action="complete-booking" id="completeBookingBtn">Hoàn tất lịch hẹn</button></div>`
                  : `<p class="text-muted">Có thể hoàn tất sau giờ hẹn</p>`
                : ""
            }
          </div>
        </section>

        <section class="panel" aria-label="Hồ sơ thú cưng">
          <div class="panel-header"><h2>Hồ sơ thú cưng</h2></div>
          <div class="panel-body">${renderPetProfile(pet, petDeleted, { weights, temperatures })}</div>
        </section>

        ${data.historyRestricted ? '<div class="form-alert" role="status">Lịch này đã đóng quá thời hạn xem hồ sơ, nên lịch sử sức khỏe của thú cưng không còn hiển thị.</div>' : ""}
        ${renderOwnerHealthSnapshot(pet, petDeleted, { weights, temperatures, vaccinations })}

        ${isBookingInFuture(booking) ? '<div class="form-alert" role="status" id="vetTooEarlyNotice">Chưa đến giờ hẹn. Bạn có thể xem hồ sơ trước; Ghi bệnh án và tiêm chủng sẽ mở sau giờ hẹn.</div>' : ""}
        ${renderMedicalRecordSection(booking, existingMr, petDeleted)}
        ${renderVitalsSection(booking, petDeleted)}
        ${renderVaccinationSection(booking, petDeleted)}

        <section class="panel" aria-label="Đơn thuốc, xét nghiệm và tệp">
          <div class="panel-header"><h2>Đơn thuốc, xét nghiệm và tệp gửi chủ nuôi</h2></div>
          <div class="panel-body" id="bookingDocsBody"></div>
        </section>

        <section class="panel" aria-label="Lịch sử tiêm chủng">
          <div class="panel-header"><h2>Lịch sử tiêm chủng</h2></div>
          <div class="panel-body" id="vaccinationHistoryBody">${renderVaccinationHistory(vaccinations)}</div>
        </section>

        <section class="panel" aria-label="Lịch sử bệnh án">
          <div class="panel-header"><h2>Lịch sử bệnh án</h2></div>
          <div class="panel-body">${renderMedicalHistory(medicalRecords)}</div>
        </section>

        <section class="panel" aria-label="Lịch sử cân nặng">
          <div class="panel-header"><h2>Lịch sử cân nặng</h2></div>
          <div class="panel-body" id="weightHistoryBody">${renderWeightHistory(weights)}</div>
        </section>

        <section class="panel" aria-label="Lịch sử nhiệt độ">
          <div class="panel-header"><h2>Lịch sử nhiệt độ</h2></div>
          <div class="panel-body" id="temperatureHistoryBody">${renderTemperatureHistory(temperatures)}</div>
        </section>`;

      const docsBody = document.getElementById("bookingDocsBody");
      if (docsBody && window.BookingDocs) window.BookingDocs.mountRecords(docsBody, booking.id);

      const completeBtn = document.getElementById("completeBookingBtn");
      if (completeBtn) {
        completeBtn.addEventListener("click", async () => {
          if (completeBtn.disabled) return;
          const hasMr = Boolean(booking.hasMedicalRecord || existingMr);
          const baseText =
            "Xác nhận đã hoàn tất lượt khám? Sau khi hoàn tất, chủ nuôi có thể đánh giá dịch vụ và không thể hoàn tác.";
          const text = hasMr
            ? baseText
            : `${baseText} Bạn chưa ghi bệnh án cho lượt khám này.`;
          const ok = await Dialog.confirm({
            title: "Hoàn tất lịch hẹn",
            text,
            confirmLabel: "Hoàn tất",
            cancelLabel: "Giữ lại",
          });
          if (!ok) return;
          completeBtn.disabled = true;
          try {
            await Api.patch(
              `/vet/bookings/${encodeURIComponent(bookingId)}/complete`,
              {},
            );
            Toast.show({
              title: "Thành công",
              message: "Đã hoàn tất lịch hẹn.",
              type: "success",
            });
            await loadDetail();
          } catch (err) {
            completeBtn.disabled = false;
            if (err && err.status === 404) {
              Toast.show({
                title: "Không tìm thấy",
                message: err.message || "Không tìm thấy lịch hẹn.",
                type: "danger",
              });
              window.location.href = "vet-bookings.html";
              return;
            }
            Toast.show({
              title: "Không thể hoàn tất",
              message: (err && err.message) || "Vui lòng thử lại.",
              type: "danger",
            });
            if (err && err.status === 409) {
              await loadDetail();
            }
          }
        });
      }

      const addendumForm = document.getElementById("addendumForm");
      if (addendumForm) {
        addendumForm.addEventListener("submit", async (event) => {
          event.preventDefault();
          const button = addendumForm.querySelector("button");
          button.disabled = true;
          try {
            await Api.post(`/vet/bookings/${encodeURIComponent(bookingId)}/medical-record/addenda`, {
              reason: addendumForm.reason.value.trim(),
              content: addendumForm.content.value.trim(),
            });
            loadDetail();
          } catch (err) {
            button.disabled = false;
            Toast.show({ title: "Không thể lưu đính chính", message: err.message, type: "warning" });
          }
        });
      }

      const mrForm = document.getElementById("medicalRecordForm");
      if (mrForm) {
        bindCounters(
          mrForm,
          ["subjective", "objective", "assessment", "plan"],
          {
            subjective: 2000,
            objective: 2000,
            assessment: 2000,
            plan: 2000,
          },
        );

        mrForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = document.getElementById("mrSubmitBtn");
          btn.disabled = true;
          showFieldErrors("mr", null);
          showFormAlert("mrFormAlert", "");

          const payload = {
            subjective: mrForm.subjective.value.trim(),
            objective: mrForm.objective.value.trim(),
            assessment: mrForm.assessment.value.trim(),
            plan: mrForm.plan.value.trim(),
          };
          if (mrForm.nextVisitDate && mrForm.nextVisitDate.value) {
            payload.nextVisitDate = mrForm.nextVisitDate.value;
          }

          try {
            await Api.post(
              `/vet/bookings/${encodeURIComponent(bookingId)}/medical-record`,
              payload,
            );
            Toast.show({
              title: "Đã lưu bệnh án",
              message: "Bệnh án đã được ghi nhận.",
              type: "success",
            });
            loadDetail();
          } catch (err) {
            btn.disabled = false;
            if (err && err.status === 422 && err.errors) {
              showFieldErrors("mr", err.errors);
              Toast.show({
                title: "Dữ liệu chưa hợp lệ",
                message: err.message,
                type: "danger",
              });
              return;
            }
            if (err && err.status === 409 && err.code === "too_early") {
              showFormAlert("mrFormAlert", err.message || "Chưa đến giờ hẹn.");
              return;
            }
            if (err && err.status === 409) {
              Toast.show({
                title: "Không thể lưu bệnh án",
                message: err.message,
                type: "warning",
              });
              loadDetail();
              return;
            }
            Toast.show({
              title: "Lỗi lưu bệnh án",
              message: (err && err.message) || "Vui lòng thử lại.",
              type: "danger",
            });
          }
        });
      }

      const vitForm = document.getElementById("vitalsForm");
      if (vitForm) {
        vitForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = document.getElementById("vitSubmitBtn");
          btn.disabled = true;
          showFieldErrors("vit", null);
          showFormAlert("vitFormAlert", "");

          const payload = {};
          if (vitForm.weightKg && vitForm.weightKg.value !== "") {
            payload.weightKg = Number(vitForm.weightKg.value);
          }
          if (vitForm.temperatureC && vitForm.temperatureC.value !== "") {
            payload.temperatureC = Number(vitForm.temperatureC.value);
          }
          if (vitForm.measuredOn && vitForm.measuredOn.value) {
            payload.measuredOn = vitForm.measuredOn.value;
          }

          try {
            await Api.post(
              `/vet/bookings/${encodeURIComponent(bookingId)}/vitals`,
              payload,
            );
            Toast.show({
              title: "Đã lưu chỉ số",
              message: "Cân nặng / nhiệt độ của thú cưng đã được ghi nhận.",
              type: "success",
            });
            loadDetail();
          } catch (err) {
            btn.disabled = false;
            if (err && err.status === 422 && err.errors) {
              showFieldErrors("vit", err.errors);
              Toast.show({
                title: "Dữ liệu chưa hợp lệ",
                message: err.message,
                type: "danger",
              });
              return;
            }
            if (err && err.status === 409 && err.code === "too_early") {
              showFormAlert("vitFormAlert", err.message || "Chưa đến giờ hẹn.");
              return;
            }
            if (err && err.status === 409) {
              Toast.show({
                title: "Không thể lưu chỉ số",
                message: err.message,
                type: "warning",
              });
              loadDetail();
              return;
            }
            Toast.show({
              title: "Lỗi lưu chỉ số",
              message: (err && err.message) || "Vui lòng thử lại.",
              type: "danger",
            });
          }
        });
      }

      const vacForm = document.getElementById("vaccinationForm");
      if (vacForm) {
        bindCounters(vacForm, ["vaccineName", "batchNo"], {
          vaccineName: 80,
          batchNo: 40,
        });
        vacForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const btn = document.getElementById("vacSubmitBtn");
          btn.disabled = true;
          showFieldErrors("vac", null);
          showFormAlert("vacFormAlert", "");

          const payload = {
            vaccineName: vacForm.vaccineName.value.trim(),
            administeredOn: vacForm.administeredOn.value,
            nextDueOn: vacForm.nextDueOn.value || null,
            batchNo: vacForm.batchNo.value.trim(),
          };

          try {
            await Api.post(
              `/vet/bookings/${encodeURIComponent(bookingId)}/vaccinations`,
              payload,
            );
            Toast.show({
              title: "Đã ghi mũi tiêm",
              message: "Thông tin tiêm chủng đã được cập nhật.",
              type: "success",
            });
            loadDetail();
          } catch (err) {
            btn.disabled = false;
            if (err && err.status === 422 && err.errors) {
              showFieldErrors("vac", err.errors);
              Toast.show({
                title: "Dữ liệu chưa hợp lệ",
                message: err.message,
                type: "danger",
              });
              return;
            }
            if (err && err.status === 409 && err.code === "too_early") {
              showFormAlert("vacFormAlert", err.message || "Chưa đến giờ hẹn.");
              return;
            }
            Toast.show({
              title: "Lỗi ghi tiêm chủng",
              message: (err && err.message) || "Vui lòng thử lại.",
              type: "danger",
            });
          }
        });
      }
    }

    function loadDetail() {
      return Panel.load(
        rootEl,
        () => Api.get(`/vet/bookings/${encodeURIComponent(bookingId)}`),
        renderDetail,
        { loading: "Đang tải hồ sơ khám…" },
      ).catch((err) => {
        if (err && err.status === 404) {
          renderNotFound();
        }
      });
    }

    loadDetail();
  });
})();
