"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Icon } from "@/components/admin/Icon";
import { topics, type Topic } from "./topics";

function fold(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
}

const entries = topics.map((topic) => ({
  topic,
  text: fold([topic.title, topic.intro, topic.action, ...topic.steps.flat(), topic.tip].join(" ")),
}));

function Article({ topic }: { topic: Topic }) {
  return (
    <article className="min-w-0 overflow-hidden rounded-card border border-border bg-surface">
      <div className="border-b border-border p-5 sm:p-7">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
              <Icon name={topic.icon} size={22} />
            </span>
            <h2 className="text-xl font-semibold tracking-tight">{topic.title}</h2>
          </div>
          <Link href={topic.href} className="inline-flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-sm font-semibold text-accent hover:underline">
            {topic.action} <Icon name="arrow" size={16} />
          </Link>
        </div>
        <p className="max-w-3xl text-pretty text-[15px] leading-7 text-content-muted">{topic.intro}</p>
      </div>
      <div className="p-5 sm:p-7">
        <ol className="max-w-4xl space-y-6">
          {topic.steps.map(([title, body], i) => (
            <li key={title} className="flex gap-3 sm:gap-4">
              <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-border bg-surface-raised text-xs font-semibold text-accent">{i + 1}</span>
              <div className="min-w-0">
                <h3 className="font-semibold leading-7">{title}</h3>
                <p className="mt-1 text-[15px] leading-7 text-content-muted [overflow-wrap:anywhere]">{body}</p>
              </div>
            </li>
          ))}
        </ol>
        <aside className="mt-7 flex gap-3 rounded-xl bg-accent-soft p-4 text-sm leading-6">
          <Icon name="guide" className="mt-1 shrink-0 text-accent" />
          <div><h3 className="font-semibold text-accent">Lưu ý</h3>{topic.tip}</div>
        </aside>
      </div>
    </article>
  );
}

export function Guide() {
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState("");
  useEffect(() => {
    function sync() {
      const index = topics.findIndex(t => t.id === window.location.hash.slice(1));
      setActive(Math.max(0, index));
      setQuery("");
    }
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const terms = fold(query.trim()).split(/\s+/);
  const results = entries.filter(({ text }) => terms.every(word => text.includes(word)));
  const current = topics[active];
  const next = topics[active + 1];
  const prev = topics[active - 1];
  function navigate() {
    setQuery("");
    window.scrollTo({ top: 0 });
  }
  if (!current) return null;
  return (
    <div>
      <div className="mb-5 flex items-center gap-3 rounded-xl border border-border bg-surface px-4 focus-within:border-accent">
        <Icon name="search" className="shrink-0 text-content-muted" size={20} />
        <input type="search" aria-label="Tìm trong hướng dẫn" placeholder="Tìm trong hướng dẫn…"
          className="h-12 min-w-0 flex-1 bg-transparent text-sm text-content outline-none placeholder:text-content-subtle"
          value={query} onChange={event => setQuery(event.target.value)} />
        <span className="hidden text-xs text-content-muted sm:block">{topics.length} chủ đề</span>
      </div>
      {query.trim() ? (
        <section className="rounded-card border border-border bg-surface p-5">
          <div className="mb-3 flex flex-wrap justify-between gap-2 text-sm">
            <h2 role="status" className="font-semibold">{results.length} chủ đề phù hợp</h2>
            <button className="text-accent hover:underline" onClick={() => setQuery("")}>Xóa tìm kiếm</button>
          </div>
          {!results.length && <p className="text-sm text-content-muted">Thử từ khóa ngắn hơn như “click”, “định tuyến” hoặc “token”.</p>}
          {results.map(({ topic }) => {
            const lines = [topic.intro, ...topic.steps.map(step => step.join(" · ")), topic.tip];
            const snippet = lines.find(line => terms.every(term => fold(line).includes(term))) ?? topic.intro;
            return (
              <a key={topic.id} href={`#${topic.id}`} onClick={navigate} className="flex items-start gap-3 border-t border-border py-4 hover:text-accent">
                <Icon name={topic.icon} className="mt-1 shrink-0 text-accent" />
                <div className="min-w-0 flex-1"><h3 className="font-semibold">{topic.title}</h3>
                  <p className="mt-1 text-sm leading-6 text-content-muted [overflow-wrap:anywhere]">{snippet}</p></div>
                <Icon name="next" className="shrink-0" />
              </a>
            );
          })}
        </section>
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[265px_minmax(0,1fr)]">
          <nav aria-label="Mục lục hướng dẫn" className="hidden rounded-card border border-border bg-surface p-2 xl:block">
            <h2 className="px-3 py-3 text-xs font-semibold uppercase tracking-wider text-content-muted">Mục lục</h2>
            {topics.map(t => (
              <a key={t.id} href={`#${t.id}`} onClick={navigate} aria-current={current.id === t.id ? "page" : undefined}
                className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm text-content-muted hover:bg-surface-raised hover:text-content aria-[current=page]:bg-accent-soft aria-[current=page]:font-medium aria-[current=page]:text-accent">
                <Icon name={t.icon} size={17} className="shrink-0" />{t.title}
              </a>
            ))}
          </nav>
          <select aria-label="Chọn chủ đề" className="h-11 w-full min-w-0 rounded-xl border border-border bg-surface px-3 text-sm text-content xl:hidden"
            value={current.id} onChange={event => { window.location.hash = event.target.value; navigate(); }}>
            {topics.map((t, i) => <option key={t.id} value={t.id}>{i + 1}. {t.title}</option>)}
          </select>
          <div className="min-w-0">
            <Article topic={current} />
            <nav className="mt-4 flex items-start justify-between gap-4 text-sm" aria-label="Chuyển chủ đề">
              {prev && <a className="flex items-center gap-2 text-content-muted hover:text-accent" href={`#${prev.id}`} onClick={navigate}>
                <Icon name="arrow" size={16} className="shrink-0 rotate-180"/>{prev.title}</a>}
              {next && <a className="ml-auto flex items-center gap-2 text-right text-accent hover:underline" href={`#${next.id}`} onClick={navigate}>
                {next.title}<Icon name="arrow" size={16} className="shrink-0" /></a>}
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}
