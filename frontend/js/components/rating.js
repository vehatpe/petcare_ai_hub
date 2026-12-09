(function () {
  'use strict';

  const Fmt = window.Fmt;

  function parseValidAvg(avg) {
    if (avg === null || avg === undefined || avg === '') return null;
    const n = Number(avg);
    if (!Number.isFinite(n) || n < 0 || n > 5) return null;
    return n;
  }

  function formatViScore(n) {
    const rounded = Math.round(n * 10) / 10;
    return String(rounded).replace('.', ',');
  }

  function stars(avg) {
    const n = parseValidAvg(avg);
    if (n === null) return '';
    const filled = Math.round(n);
    const label = `Điểm ${formatViScore(n)} trên 5`;
    let html = `<span class="rating-stars" role="img" aria-label="${Fmt.esc(label)}">`;
    for (let i = 1; i <= 5; i += 1) {
      if (i <= filled) {
        html += '<span class="rating-star rating-star--full" aria-hidden="true">★</span>';
      } else {
        html += '<span class="rating-star rating-star--empty" aria-hidden="true">☆</span>';
      }
    }
    html += '</span>';
    return html;
  }

  function summary(avg, count) {
    const nAvg = parseValidAvg(avg);
    const nCount = Number(count);
    if (nAvg === null || !Number.isFinite(nCount) || nCount <= 0) {
      return '<span class="rating-summary rating-summary--empty">Chưa có đánh giá</span>';
    }
    const scoreText = formatViScore(nAvg);
    return (
      `<span class="rating-summary">` +
      `${stars(nAvg)} ` +
      `<span class="rating-score">${Fmt.esc(scoreText)} ★</span> ` +
      `<span class="rating-count">· ${Fmt.esc(String(Math.floor(nCount)))} đánh giá</span>` +
      `</span>`
    );
  }

  function picker(name, selectedValue) {
    const safeName = Fmt.esc(name || 'rating');
    const selected = Number(selectedValue) || 0;
    let items = '';
    for (let i = 1; i <= 5; i += 1) {
      const checked = selected === i ? ' checked' : '';
      const active = i <= selected ? ' is-selected' : '';
      const glyph = i <= selected ? '★' : '☆';
      items +=
        `<label class="rating-picker-label${active}">` +
        `<input type="radio" class="rating-picker-input" name="${safeName}" value="${i}" aria-label="${i} sao"${checked}>` +
        `<span class="rating-picker-star" aria-hidden="true">${glyph}</span>` +
        `</label>`;
    }
    return (
      `<fieldset class="rating-picker">` +
      `<legend class="sr-only">Chọn số sao đánh giá</legend>` +
      `<div class="rating-picker-stars">${items}</div>` +
      `</fieldset>`
    );
  }

  window.Rating = {
    stars,
    summary,
    picker,
  };
})();
