"use client";

export default function PrivateError({ reset }: { reset: () => void }) {
  return (
    <div className="max-w-xl py-12">
      <h1 className="text-4xl font-extrabold">Екранът не се отвори</h1>
      <p className="mt-3 text-lg">Грешката е в Live OS, не във фабриката. Нищо не е променено.</p>
      <button type="button" onClick={reset} className="mt-6 min-h-12 rounded-xl bg-cobalt px-6 text-lg font-bold text-white">Опитай пак</button>
    </div>
  );
}
