const command = document.getElementById('install-command');
const skill = document.getElementById('skill-source');
const copy = document.querySelector('.copy');
const status = document.getElementById('copy-status');

if (window.location.protocol === 'https:' || window.location.protocol === 'http:') {
  const skillUrl = new URL(skill.href);
  skillUrl.hash = '';
  skillUrl.search = '';
  const quotedUrl = "'" + skillUrl.href.replace(/'/g, "'\\''") + "'";
  function token(type, text) {
    const span = document.createElement('span');
    span.className = 'shell-' + type;
    span.textContent = text;
    return span;
  }
  command.replaceChildren(
    token('command', 'mkdir'), ' ', token('option', '-p'), ' ',
    token('path', '.agents/skills/looker'), ' ', token('operator', '&&'), '\n  ',
    token('command', 'curl'), ' ', token('option', '-fsSL'), ' ',
    token('path', quotedUrl), ' ', token('operator', '\\'), '\n    ',
    token('option', '-o'), ' ', token('path', '.agents/skills/looker/SKILL.md'),
  );
  document.getElementById('install-context').textContent = 'Run from the root of your Codex project.';
}

let copyTimer;
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(command.textContent);
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(command);
    command.parentElement.focus();
    selection.removeAllRanges();
    selection.addRange(range);
    status.textContent = 'Command selected. Use your keyboard to copy it.';
    return;
  }
  copy.textContent = 'Copied';
  status.textContent = 'Install command copied.';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => { copy.textContent = 'Copy command'; }, 1800);
});

document.querySelectorAll('.stack img').forEach(image => {
  function hideUnavailableLogo() { image.hidden = true; }
  image.addEventListener('error', hideUnavailableLogo);
  if (image.complete && !image.naturalWidth) hideUnavailableLogo();
});

const valuation = document.querySelector('.valuation-form');
const valuationUrl = document.getElementById('valuation-url');
const valuationKeywords = document.getElementById('valuation-keywords');
const valuationResult = document.getElementById('valuation-result');
const valuationSubmit = valuation.querySelector('[type="submit"]');
const demandLabels = {
  high: 'High demand in Looker',
  some: 'Some demand in Looker',
  limited: 'Limited demand data in Looker',
};

valuation.addEventListener('submit', async event => {
  event.preventDefault();
  valuationSubmit.disabled = true;
  valuationResult.textContent = 'Checking demand…';
  try {
    const response = await fetch('/api/valuation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: valuationUrl.value.trim(),
        keywords: valuationKeywords.value.split(',').map(term => term.trim()).filter(Boolean),
      }),
    });
    if (!response.ok) {
      valuationResult.textContent = response.status < 500
        ? await response.text()
        : 'Could not check demand. Try again.';
      return;
    }
    const { demand, keywords } = await response.json();
    valuationResult.textContent = demand.signal === 'unavailable'
      ? 'Add keywords to check demand for this URL.'
      : `${demandLabels[demand.signal]} for ${keywords.join(', ')} over the past ${demand.window_days} days.`;
  } catch {
    valuationResult.textContent = 'Could not check demand. Try again.';
  } finally {
    valuationSubmit.disabled = false;
  }
});

valuationSubmit.disabled = false;
