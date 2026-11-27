// extract.js — injected into the job page on click. Reads the page DOM and
// returns a plain payload for the capture server. Must be self-contained:
// it is injected as a classic script, not a module.
(function () {
  const url = location.href;

  function clean(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function text(selector, root) {
    const el = (root || document).querySelector(selector);
    return el ? clean(el.innerText || el.textContent) : '';
  }

  function html(selector, root) {
    const el = (root || document).querySelector(selector);
    return el ? el.innerHTML : '';
  }

  function sourceFromUrl(u) {
    const s = String(u).toLowerCase();
    if (s.includes('linkedin.com')) return 'linkedin';
    if (s.includes('jobstreet.com')) return 'jobstreet';
    return '';
  }

  function jobIdFromUrl(u) {
    const s = String(u);
    let m = s.match(/jobstreet\.com\/(?:[a-z-]+\/)?job\/(\d+)/i);
    if (m) return m[1];
    m = s.match(/linkedin\.com\/jobs\/view\/(?:[^/?#]*-)?(\d{6,})/i) || s.match(/[?&]currentJobId=(\d{6,})/i);
    if (m) return m[1];
    return '';
  }

  function criteriaItems() {
    return Array.from(document.querySelectorAll('.description__job-criteria-item')).map(el => {
      const sub = el.querySelector('.description__job-criteria-subheader');
      const val = el.querySelector('.description__job-criteria-text');
      const s = sub ? clean(sub.innerText) : '';
      const v = val ? clean(val.innerText) : '';
      return s && v ? s + ': ' + v : (s || v);
    }).filter(Boolean);
  }

  /** First selector whose element has real content (longer than minChars). */
  function firstHtml(selectors, minChars) {
    const min = minChars || 100;
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && (el.innerHTML || '').trim().length > min) return el.innerHTML;
    }
    return '';
  }

  /** The schema.org JobPosting that LinkedIn includes for search engines. */
  function jsonLdJobPosting() {
    const currentId = jobIdFromUrl(location.href);
    let first = null;
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    for (const s of scripts) {
      let raw;
      try { raw = JSON.parse(s.textContent || ''); } catch (e) { continue; }
      const items = Array.isArray(raw) ? raw : (raw && raw['@graph'] ? raw['@graph'] : [raw]);
      for (const item of items) {
        if (!item) continue;
        const t = item['@type'];
        const isPosting = t === 'JobPosting' || (Array.isArray(t) && t.indexOf('JobPosting') >= 0);
        if (!isPosting) continue;
        if (!first) first = item;
        const decoy = String((item.identifier && (item.identifier.value || item.identifier)) || '') + ' ' + String(item.url || '');
        if (currentId && decoy.indexOf(currentId) >= 0) return item;
      }
    }
    return first;
  }

  function ldLocation(ld) {
    const loc = ld.jobLocation;
    if (!loc) return '';
    const place = Array.isArray(loc) ? loc[0] : loc;
    const addr = place && place.address;
    if (!addr) return '';
    const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry]
      .map(clean).filter(Boolean);
    return parts.filter((p, i) => parts.indexOf(p) === i).join(', ');
  }

  function linkedinDescriptionHtml() {
    const direct = firstHtml([
      '#job-details',
      '.show-more-less-html__markup',
      '.jobs-description-content__text',
      '.jobs-description-content__text--stretch',
      '.jobs-box__html-content',
      '.jobs-description__content',
      '.job-details-about-the-job-module__description',
      '[class*="jobs-description-content"]',
      '[class*="about-the-job-module"]',
    ]);
    if (direct) return direct;

    // Fallback: climb from the "About the job" heading to the largest ancestor
    // that still looks like the description (not the whole page).
    const heading = Array.from(document.querySelectorAll('h2, h3')).find(el =>
      /^about the job$/i.test(clean(el.textContent)));
    if (heading) {
      let best = null;
      let node = heading.parentElement;
      for (let i = 0; node && i < 10; i++, node = node.parentElement) {
        const t = clean(node.innerText);
        if (t.length < 200) continue;
        if (t.length > 6000 && /about the company|see more jobs|set alert for similar|job search faster/i.test(t)) break;
        best = node;
      }
      if (best) return best.innerHTML;
    }
    return '';
  }

  function linkedinWorkMode() {
    const els = Array.from(document.querySelectorAll(
      '[class*="workplace-type"], [class*="job-insight"], [class*="topcard__flavor"], [class*="top-card-layout__flavor"]'));
    for (const el of els) {
      const t = clean(el.innerText || el.textContent);
      if (/^(on-?site|hybrid|remote|work from home)$/i.test(t)) return t;
    }
    return '';
  }

  /** Parse LinkedIn's page title / og:title: "Company hiring Title in Location | LinkedIn". */
  function parseLinkedInTitle(raw) {
    const t = clean(raw);
    let m = t.match(/^(.*?)\s+hiring\s+(.*?)\s+in\s+(.*?)\s*\|\s*LinkedIn$/i);
    if (m) return { company: m[1], title: m[2], location: m[3] };
    m = t.match(/^(.*?)\s+at\s+(.*?)\s*\|\s*LinkedIn$/i);
    if (m) return { title: m[1], company: m[2] };
    return { title: t.replace(/\s*\|\s*LinkedIn\s*$/i, '') };
  }

  function metaContent(prop) {
    const el = document.querySelector('meta[property="' + prop + '"], meta[name="' + prop + '"]');
    return el ? clean(el.getAttribute('content')) : '';
  }

  const source = sourceFromUrl(url);
  if (!source) return null;

  const payload = { source, url, jobId: jobIdFromUrl(url) };

  if (source === 'linkedin') {
    const ld = jsonLdJobPosting();
    if (ld) {
      payload.title = clean(ld.title);
      const org = ld.hiringOrganization;
      payload.company = clean(typeof org === 'string' ? org : (org && org.name));
      payload.location = ldLocation(ld);
      payload.descriptionHtml = typeof ld.description === 'string' ? ld.description : '';
    }

    // LinkedIn's own page title / og:title usually carry all three.
    const dt = parseLinkedInTitle(document.title);
    const og = parseLinkedInTitle(metaContent('og:title'));

    if (!payload.title) {
      payload.title = dt.title || og.title ||
        text('h1') ||
        text('.job-details-jobs-unified-top-card__job-title') ||
        text('[class*="job-title"]') ||
        text('.top-card-layout__title') ||
        text('.topcard__title');
    }
    if (!payload.company) {
      payload.company = dt.company || og.company ||
        text('.job-details-jobs-unified-top-card__company-name') ||
        text('.topcard__org-name-link') ||
        text('[data-tracking-control-name="public_jobs_topcard-org-name"]') ||
        text('.jobs-unified-top-card__company-name') ||
        text('[class*="company-name"]') ||
        text('a[href*="/company/"]');
    }
    if (!payload.location) {
      payload.location = dt.location || og.location ||
        text('.job-details-jobs-unified-top-card__bullet') ||
        text('.topcard__flavor--bullet') ||
        text('.jobs-unified-top-card__bullet');
      if (!payload.location) {
        const primary = text('.job-details-jobs-unified-top-card__primary-description-container') ||
          text('[class*="primary-description"]');
        if (primary) payload.location = primary.split('·')[0].trim();
      }
    }
    if (!payload.descriptionHtml || payload.descriptionHtml.length < 100) {
      payload.descriptionHtml = linkedinDescriptionHtml() || payload.descriptionHtml;
    }
    if (!payload.location) {
      const plain = String(payload.descriptionHtml || '').replace(/<[^>]+>/g, ' ');
      const m = plain.match(/(?:Work\s+)?Location\s*[:：]\s*([^\n•]+)/i);
      if (m) payload.location = clean(m[1]);
    }
    payload.criteria = criteriaItems();
    payload.companyProfileHtml = firstHtml([
      '.jobs-company__box',
      '.jobs-company__content',
      '[data-test-id="company-profile"]',
      '[class*="company-profile"]',
      '[class*="company-module"]',
    ]);
    payload.workMode = linkedinWorkMode();
  } else if (source === 'jobstreet') {
    payload.title = text('[data-automation="job-detail-title"]');
    payload.company = text('[data-automation="advertiser-name"]');
    payload.location = text('[data-automation="job-detail-location"]');
    payload.workType = text('[data-automation="job-detail-work-type"]');
    payload.salary = text('[data-automation="job-detail-salary"]');
    payload.classification = text('[data-automation="job-detail-classifications"]');
    payload.descriptionHtml = html('[data-automation="jobAdDetails"]');
    payload.companyProfileHtml = html('[data-automation="company-profile"]');
    payload.workMode = '';
  }

  return payload;
})();
