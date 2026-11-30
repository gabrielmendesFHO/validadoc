import { LockKeyhole, ShieldCheck } from "lucide-react";

export default function AuthLayout({ children }) {
  return (
    <main className="login-page">
      <section className="login-brand-panel">
        <div className="login-logo"><ShieldCheck size={30} /> ValidaDoc</div>
        <div className="login-brand-copy">
          <span>Segurança e transparência</span>
          <h1>Documentos validados. Bolsas que chegam a quem precisa.</h1>
          <p>Uma jornada simples, segura e acompanhada em cada etapa.</p>
        </div>
        <div className="login-art" aria-hidden="true"><LockKeyhole size={104} /></div>
      </section>
      <section className="login-form-panel">
        {children}
        <footer>Instituição de Ensino · ValidaDoc © 2025</footer>
      </section>
    </main>
  );
}
