/**
 * Tailoring.gs — the resume-tailoring domain: how to rewrite the resume for one
 * job, how to read the reply, and how to work through a list of analyzed jobs.
 * No sheet or vendor code.
 */

/** Builds the prompts for one tailored resume. */
class TailorPromptBuilder {
  constructor(todayIso) { this.today_ = todayIso; }

  build(job, resume, tips) {
    return { system: this.system_(), user: this.user_(job, resume, tips) };
  }

  system_() {
    return [
      'You are an expert resume writer helping a candidate apply for one specific job in Malaysia.',
      'Rewrite the candidate\'s resume so it is tailored to this job.',
      'Today is ' + this.today_ + '.',
      '',
      'Hard rules:',
      '- Use ONLY facts, employers, dates, degrees, projects, skills and achievements that appear in the original resume.',
      '- Never invent or exaggerate experience, titles, dates, metrics, certifications or skills.',
      '- You may reorder bullets, rewrite wording, and emphasise existing experience that is relevant to this job.',
      '- Apply the recruiter\'s resume tips only where the original resume supports them.',
      '- Keep it truthful and ATS-friendly, and fit everything on one page if possible.',
      '- One-page rules: profile is 3 sentences, use at most 3 bullets per role, and drop anything not relevant to this job.',
      '- Copy the candidate\'s contact details, dates, education details and references exactly as written.',
      '- Do not output a PROJECTS section; it is added automatically.',
      '',
      'Respond with ONLY a JSON object, no markdown, in this exact shape:',
      '{',
      '  "name": "candidate full name",',
      '  "headline": "candidate headline or degree line",',
      '  "location": "city, state",',
      '  "phone": "phone number",',
      '  "email": "email address",',
      '  "linkedin_label": "text after LinkedIn : in the original resume (empty if absent)",',
      '  "profile": "tailored 3-sentence professional profile",',
      '  "education": [{"dates": "...", "degree": "degree and institution exactly as written", "location": "...", "details": ["CGPA: ...", "..."]}],',
      '  "experience": [{"title": "role", "company": "employer", "dates": "...", "bullets": ["...", "..."]}],',
      '  "leadership": [{"dates": "...", "title": "..."}],',
      '  "extracurricular": [{"dates": "...", "activity": "..."}],',
      '  "awards": [{"dates": "...", "award": "..."}],',
      '  "languages": [{"language": "...", "level": "..."}],',
      '  "references": [{"name": "...", "position": "...", "email": "...", "phone": "..."}]',
      '}',
      'Use an empty string for missing contact fields and an empty array for missing sections.',
    ].join('\n');
  }

  user_(job, resume, tips) {
    return [
      '## JOB',
      job.title ? 'Title: ' + job.title : '',
      'Company: ' + job.company,
      'Location: ' + job.location + (job.workMode ? ' (' + job.workMode + ')' : ''),
      'URL: ' + job.url,
      '',
      job.description,
      '',
      '## RECRUITER RESUME TIPS',
      tips || '(none)',
      '',
      '## ORIGINAL RESUME',
      resume,
    ].join('\n');
  }
}

/** Turns the model's JSON reply into structured resume data. */
class TailoredResumeParser {
  /** @return {{data:TailoredResume}|{error:string}} */
  parse(text) {
    try {
      const s = String(text || '').trim();
      const start = s.indexOf('{');
      const end = s.lastIndexOf('}');
      if (start < 0 || end <= start) throw new Error('no JSON in reply');
      const r = JSON.parse(s.slice(start, end + 1));
      const data = {
        name: TailoredResumeParser.text_(r.name),
        headline: TailoredResumeParser.text_(r.headline),
        location: TailoredResumeParser.text_(r.location),
        phone: TailoredResumeParser.text_(r.phone),
        email: TailoredResumeParser.text_(r.email),
        linkedinLabel: TailoredResumeParser.text_(r.linkedin_label),
        profile: TailoredResumeParser.text_(r.profile),
        education: TailoredResumeParser.items_(r.education).map(e => ({
          dates: TailoredResumeParser.text_(e.dates),
          degree: TailoredResumeParser.text_(e.degree),
          location: TailoredResumeParser.text_(e.location),
          details: TailoredResumeParser.list_(e.details),
        })).filter(e => e.dates || e.degree || e.details.length),
        experience: TailoredResumeParser.items_(r.experience).map(e => ({
          title: TailoredResumeParser.text_(e.title),
          company: TailoredResumeParser.text_(e.company),
          dates: TailoredResumeParser.text_(e.dates),
          bullets: TailoredResumeParser.list_(e.bullets).slice(0, 3),
        })).filter(e => e.title || e.company || e.bullets.length),
        leadership: TailoredResumeParser.items_(r.leadership).map(e => ({
          dates: TailoredResumeParser.text_(e.dates),
          title: TailoredResumeParser.text_(e.title),
        })).filter(e => e.dates || e.title),
        extracurricular: TailoredResumeParser.items_(r.extracurricular).map(e => ({
          dates: TailoredResumeParser.text_(e.dates),
          activity: TailoredResumeParser.text_(e.activity),
        })).filter(e => e.dates || e.activity),
        awards: TailoredResumeParser.items_(r.awards).map(e => ({
          dates: TailoredResumeParser.text_(e.dates),
          award: TailoredResumeParser.text_(e.award),
        })).filter(e => e.dates || e.award),
        languages: TailoredResumeParser.items_(r.languages).map(e => ({
          language: TailoredResumeParser.text_(e.language),
          level: TailoredResumeParser.text_(e.level),
        })).filter(e => e.language),
        references: TailoredResumeParser.items_(r.references).map(e => ({
          name: TailoredResumeParser.text_(e.name),
          position: TailoredResumeParser.text_(e.position),
          email: TailoredResumeParser.text_(e.email),
          phone: TailoredResumeParser.text_(e.phone),
        })).filter(e => e.name),
      };
      if (!data.name) throw new Error('missing name');
      if (!data.profile) throw new Error('missing profile');
      if (!data.education.length && !data.experience.length) throw new Error('missing education and experience');
      return { data: data };
    } catch (e) {
      return { error: 'Could not read the model\'s resume reply (' + e.message + '). Try again.' };
    }
  }

  static text_(value) {
    return value == null ? '' : String(value).trim();
  }

  static list_(value) {
    if (!value) return [];
    return (Array.isArray(value) ? value : [value])
      .map(s => TailoredResumeParser.text_(s))
      .filter(s => s);
  }

  static items_(value) {
    if (!value) return [];
    return (Array.isArray(value) ? value : [value])
      .filter(x => x && typeof x === 'object');
  }
}

/** Orchestrates writing tailored resumes for analyzed jobs. */
class ResumeTailoringService {
  /**
   * @param {{llm:LlmClient, prompts:TailorPromptBuilder, parser:TailoredResumeParser,
   *          docs:ResumeDocRepository, results:MatchResultRepository,
   *          progress:ToastProgressReporter, providerLabel:string, model:string,
   *          stop?:StopFlag, maxRuntimeMs?:number, parallelRequests?:number,
   *          clock?:{now:function():number}}} deps
   */
  constructor(deps) {
    this.d_ = deps;
    this.clock_ = deps.clock || { now: () => Date.now() };
  }

  /**
   * @param {{key:string, job:Job, tips:string, link?:string}[]} entries
   * @param {string} resume original resume text
   * @return {{done:number, failed:number, remaining:number}}
   */
  run(entries, resume) {
    const { llm, prompts, parser, docs, results, progress, providerLabel, model, stop } = this.d_;
    const parallel = this.d_.parallelRequests || TAILORING.parallelRequests;
    const budget = this.d_.maxRuntimeMs == null ? SCRIPT_SAFE_RUNTIME_MS : this.d_.maxRuntimeMs;
    const started = this.clock_.now();
    let done = 0, failed = 0, stopped = false;

    if (budget <= 0 || !entries.length) {
      return { done: done, failed: failed, remaining: entries.length, stopped: stopped };
    }

    progress.report('Tailoring ' + entries.length + ' resume(s) with ' + providerLabel + '…');

    for (let i = 0; i < entries.length; i += parallel) {
      if (this.clock_.now() - started > budget) break;
      if (stop && stop.requested()) { stopped = true; break; }

      const batch = entries.slice(i, i + parallel);
      const chats = batch.map(entry => Object.assign(prompts.build(entry.job, resume, entry.tips), {
        model: model,
        maxTokens: TAILORING.maxOutputTokens,
        temperature: TAILORING.temperature,
      }));
      const replies = llm.completeAll(chats);

      batch.forEach((entry, k) => {
        const reply = replies[k];
        if (!reply.ok) {
          failed++;
          this.saveFailure_(entry, reply.error);
          return;
        }
        const parsed = parser.parse(reply.text);
        if (parsed.error) {
          failed++;
          this.saveFailure_(entry, parsed.error);
          return;
        }
        try {
          const title = ResumeTailoringService.docTitle_(entry.job);
          const oldUrl = ResumeTailoringService.hasDoc_(entry) ? entry.link : '';
          const url = docs.create(title, parsed.data);
          results.saveTailoredLink(entry.key, url);
          if (oldUrl) docs.trash(oldUrl);
          done++;
        } catch (e) {
          failed++;
          this.saveFailure_(entry, e.message);
        }
      });
      progress.report('Tailored ' + (done + failed) + ' of ' + entries.length + '…');
    }

    return { done: done, failed: failed, remaining: Math.max(0, entries.length - done - failed), stopped: stopped };
  }

  saveFailure_(entry, message) {
    if (ResumeTailoringService.hasDoc_(entry)) {
      console.warn('Kept existing tailored resume for ' + entry.key + ': ' + message);
      return;
    }
    const text = 'Failed: ' + String(message || 'unknown error').slice(0, 500);
    try {
      this.d_.results.saveTailoredLink(entry.key, text);
    } catch (e) {
      console.warn('Could not save tailoring failure for ' + entry.key + ': ' + e.message);
    }
  }

  static hasDoc_(entry) {
    return /^https?:\/\//i.test(String(entry.link || '').trim());
  }

  static docTitle_(job) {
    const parts = ['Resume', job.company, job.title]
      .map(s => String(s || '').trim())
      .filter(Boolean);
    return parts.join(' – ').slice(0, 120);
  }
}
