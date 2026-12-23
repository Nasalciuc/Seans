import type { Mail } from './mailer.js';

const OTP = {
  ro: {
    subject: (code: string) => `${code} e codul tău pentru Seans`,
    intro: 'Codul tău de intrare:',
    outro: 'E valabil 5 minute. Dacă nu l-ai cerut tu, nu trebuie să faci nimic.',
  },
  ru: {
    subject: (code: string) => `${code} — ваш код для Seans`,
    intro: 'Ваш код для входа:',
    outro: 'Он действует 5 минут. Если вы его не запрашивали, ничего делать не нужно.',
  },
};

export function otpMail(to: string, code: string, locale: string): Mail {
  const text = OTP[locale as keyof typeof OTP] ?? OTP.ro;
  return {
    to,
    subject: text.subject(code),
    text: `${text.intro}\n\n${code}\n\n${text.outro}\n`,
    html: `<!doctype html>
<body style="margin:0;padding:32px 16px;background:#F4EEE3;color:#1B1612;font:16px/1.5 system-ui,sans-serif">
  <div style="max-width:420px;margin:0 auto;padding:32px;background:#FBF8F2;border-radius:16px">
    <p style="margin:0 0 24px;font-weight:700">Seans</p>
    <p style="margin:0 0 8px">${text.intro}</p>
    <p style="margin:0 0 24px;font:700 36px/1.2 ui-monospace,monospace;letter-spacing:.18em">${code}</p>
    <p style="margin:0;color:#6F655A;font-size:14px">${text.outro}</p>
  </div>
</body>`,
  };
}
