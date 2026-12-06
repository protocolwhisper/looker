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
