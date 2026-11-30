import logging
import smtplib
import ssl
from email.message import EmailMessage
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from ..config import settings

logger = logging.getLogger(__name__)

def smtp_disponivel() -> bool:
    return settings.smtp_enabled and bool(
        settings.smtp_server and settings.smtp_username and settings.smtp_password and settings.smtp_from_email
    )


def _enviar_mensagem(msg: EmailMessage | MIMEMultipart) -> None:
    with smtplib.SMTP(settings.smtp_server, settings.smtp_port, timeout=10) as server:
        server.starttls(context=ssl.create_default_context())
        server.login(settings.smtp_username, settings.smtp_password)
        server.send_message(msg)


def enviar_email_recuperacao(email_destino: str, link: str) -> None:
    msg = EmailMessage()
    msg["From"] = settings.smtp_from_email
    msg["To"] = email_destino
    msg["Subject"] = "Redefina sua senha do ValidaDoc"
    msg.set_content(
        "Use o link abaixo para escolher uma nova senha. Ele é válido por 15 minutos e só pode ser usado uma vez."
        f"\n\n{link}\n\nSe você não pediu a redefinição, ignore este e-mail."
    )
    try:
        _enviar_mensagem(msg)
    except OSError as exc:
        logger.warning("Falha no SMTP durante a recuperação de senha (%s).", type(exc).__name__)


def enviar_email_boas_vindas(email_destino: str, nome_candidato: str, senha_temporaria: str):
    """Envia um e-mail de boas-vindas com a senha provisória gerada."""
    
    if not settings.smtp_enabled:
        return
    if not smtp_disponivel():
        logger.warning("SMTP não configurado. O e-mail de boas-vindas não será enviado.")
        return

    assunto = "Sua inscrição foi recebida - Acesso ao Portal"
    
    corpo_html = f"""
    <html>
        <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
            <h2 style="color: #0056b3;">Olá, {nome_candidato}!</h2>
            <p>Seu pré-cadastro foi realizado com sucesso em nosso sistema.</p>
            <p>Para acompanhar o status da sua inscrição e enviar os documentos necessários, acesse o portal usando suas credenciais:</p>
            <div style="background-color: #f8f9fa; padding: 15px; border-radius: 5px; margin: 20px 0;">
                <p style="margin: 0;"><strong>E-mail:</strong> {email_destino}</p>
                <p style="margin: 0;"><strong>Senha Provisória:</strong> {senha_temporaria}</p>
            </div>
            <p><em>Recomendamos que você altere esta senha no seu primeiro acesso.</em></p>
            <br>
            <p>Atenciosamente,<br>Equipe de Admissão</p>
        </body>
    </html>
    """

    msg = MIMEMultipart()
    msg['From'] = settings.smtp_from_email
    msg['To'] = email_destino
    msg['Subject'] = assunto
    
    msg.attach(MIMEText(corpo_html, 'html'))

    try:
        _enviar_mensagem(msg)
        logger.info(f"E-mail de boas-vindas enviado para {email_destino}")
    except Exception as e:
        logger.error(f"Falha ao enviar e-mail para {email_destino}: {str(e)}")

