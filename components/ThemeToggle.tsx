"use client";

import { useEffect, useState } from "react";

type Theme = "light" | "dark";

/** 선택한 테마는 이 브라우저(localStorage)에만 저장됩니다. 처음 방문하면 기기 설정(라이트/다크)을 따릅니다. */
export const THEME_STORAGE_KEY = "krw-theme";

/** <head>에서 그리기 전에 실행해 화면 깜빡임을 막는 스크립트 */
export const themeInitScript = `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t!=='light'&&t!=='dark'){t=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='light'}})();`;

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    // React가 화면을 다시 그리며 <html>의 표시를 지운 경우에도 저장된 테마를 다시 적용
    let current: Theme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === "light" || stored === "dark") current = stored;
      else if (!document.documentElement.dataset.theme && window.matchMedia?.("(prefers-color-scheme: dark)").matches) current = "dark";
    } catch {
      // 저장소를 못 읽으면 현재 표시를 그대로 사용
    }
    document.documentElement.dataset.theme = current;
    setTheme(current);
  }, []);

  function apply(next: Theme) {
    const root = document.documentElement;
    root.classList.add("theme-anim");
    window.setTimeout(() => root.classList.remove("theme-anim"), 450);
    root.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // 저장이 막힌 브라우저에서는 이번 화면에만 적용
    }
    setTheme(next);
  }

  return (
    <div className="theme-toggle" role="radiogroup" aria-label="화면 테마">
      <button type="button" role="radio" aria-checked={theme === "light"} title="라이트 모드" onClick={() => apply("light")}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
        <span>라이트</span>
      </button>
      <button type="button" role="radio" aria-checked={theme === "dark"} title="다크 모드" onClick={() => apply("dark")}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
        <span>다크</span>
      </button>
    </div>
  );
}
