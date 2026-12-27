"use client";

import { useAutoRecover } from "@/lib/recover";

/** Shown instead of a blank page if something fails (e.g. the database is briefly unreachable). It first tries again by itself. */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  const trying = useAutoRecover(error, retry);
  const digest = (error as { digest?: string } | null)?.digest;
  return (
    <main className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-3 px-4 py-16 text-center">
      <p className="text-4xl">🛠️</p>
      <h1 className="text-2xl font-bold">משהו השתבש לרגע</h1>
      <p role="status" className="text-slate-600">
        {trying
          ? "המערכת מנסה לטעון את הדף מחדש. אין צורך לעשות כלום."
          : "המערכת לא הצליחה לטעון את הדף. אפשר לנסות שוב בעוד רגע. אם התקלה דחופה ולא מסתדרת – פנו טלפונית לצוות ה-IT."}
      </p>
      <button onClick={() => retry()} className="btn">ניסיון חוזר</button>
      {digest && <p className="text-xs text-slate-400" dir="ltr">קוד שגיאה: {digest}</p>}
    </main>
  );
}
