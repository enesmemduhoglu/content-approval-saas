"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";

type Tab = "queue" | "archive";

const TABS: { key: Tab; label: string; href: string }[] = [
  { key: "queue", label: "Kuyruk", href: "/portal" },
  { key: "archive", label: "Arşiv", href: "/portal?sekme=arsiv" },
];

/**
 * V13c — "Kuyruk | Arşiv" sekmeleri ve altındaki içerik.
 *
 * İstemci bileşeni, çünkü iki sekme AYNI sayfa (`/portal`, yalnız `?sekme`
 * farklı): Next aynı segmentte `loading.tsx`'i yeniden göstermiyor, sunucu
 * cevap verene kadar eski ekran donuk duruyordu ve kullanıcı "basmadı mı"
 * diye bekliyordu (2026-12-07). Basılan sekme hemen seçili görünür, içerik
 * yeni sayfa gelene kadar soluklaşır.
 *
 * Bağlantı yine gerçek `<a href>`: JS yüklenmeden de, yeni sekmede açmada da
 * çalışır; yalnızca sol tık yakalanır.
 */
export function QueueTabs({ active, children }: { active: Tab; children: ReactNode }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [target, setTarget] = useState<Tab>(active);

  // Geri/ileri tuşuyla gelen yeni sayfa kendi sekmesini getirir.
  useEffect(() => setTarget(active), [active]);

  function go(event: React.MouseEvent<HTMLAnchorElement>, tab: Tab, href: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    if (tab === target && !pending) return;
    setTarget(tab);
    startTransition(() => router.push(href));
  }

  return (
    <>
      <nav className="p-seg" aria-label="Kuyruk ve arşiv">
        {TABS.map((tab) => (
          <a
            key={tab.key}
            href={tab.href}
            className="p-seg-tab"
            aria-current={target === tab.key ? "page" : undefined}
            onClick={(event) => go(event, tab.key, tab.href)}
          >
            {tab.label}
          </a>
        ))}
      </nav>
      <div className={pending ? "p-tab-body p-tab-body--pending" : "p-tab-body"} aria-busy={pending}>
        {children}
      </div>
    </>
  );
}
