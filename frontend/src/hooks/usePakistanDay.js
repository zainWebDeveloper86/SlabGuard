import { useEffect, useState } from "react";

const pakistanDayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit",
});

export function getPakistanDay() { return pakistanDayFormatter.format(new Date()); }

export function usePakistanDay() {
  const [day, setDay] = useState(getPakistanDay);

  useEffect(() => {
    let active = true, timer;
    const checkDay = () => {
      if (active) setDay(getPakistanDay());
    };
    const scheduleMidnight = () => {
      const now = new Date();
      const today = pakistanDayFormatter.format(now);
      const nextMidnight = new Date(`${today}T00:00:00+05:00`).getTime() + 86400000;
      timer = setTimeout(() => {
        if (!active) return;
        checkDay();
        scheduleMidnight();
      }, Math.max(1, nextMidnight - now.getTime()));
    };
    scheduleMidnight();
    window.addEventListener("focus", checkDay);
    document.addEventListener("visibilitychange", checkDay);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("focus", checkDay);
      document.removeEventListener("visibilitychange", checkDay);
    };
  }, []);

  return day;
}
