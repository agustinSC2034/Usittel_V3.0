(function () {
  const whatsappConfig = {
    phone: "5492494060345",
    text: "Hola! Quiero consultar cobertura de fibra óptica en Tandil.",
    messagesBySource: {
      hero: "Hola! Quiero consultar cobertura de fibra óptica en Tandil.",
      "plan-fibra-100": "Hola! Quiero consultar por el plan Fibra 100.",
      "plan-fibra-300": "Hola! Quiero consultar por el plan Fibra 300.",
      "plan-fibra-500": "Hola! Quiero consultar por el plan Fibra 500.",
      "plan-1000-megas": "Hola! Quiero consultar por el plan 1000 Megas.",
      "coverage-card": "Hola! Quiero verificar cobertura en mi domicilio en Tandil.",
      "final-cta": "Hola! Quiero verificar cobertura y conocer los planes de fibra óptica.",
      "sticky-mobile": "Hola! Quiero consultar cobertura de fibra óptica en Tandil.",
    },
  };

  function buildWhatsappUrl(source) {
    const message = (source && whatsappConfig.messagesBySource[source]) || whatsappConfig.text;
    return `https://wa.me/${whatsappConfig.phone}?text=${encodeURIComponent(
      message
    )}`;
  }

  function trackWhatsappClick(source) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({
      event: "whatsapp_google_ads_click",
      whatsapp_source: source || "landing",
      whatsapp_phone: whatsappConfig.phone,
    });

    // Tracking real:
    // Hoy este archivo solo empuja un evento a dataLayer.
    // Para medir conversiones reales hay que instalar GTM o gtag en el sitio
    // y conectar el evento whatsapp_google_ads_click con Google Ads.
    // Ejemplo futuro:
    // gtag("event", "conversion", { send_to: "AW-CONVERSION_ID/LABEL" });
  }

  function wireWhatsappCtas() {
    document.querySelectorAll("[data-whatsapp-cta], a[href^='https://wa.me/5492494060345']").forEach((link) => {
      if (link.dataset.whatsappWired === "true") return;
      const source = link.getAttribute("data-whatsapp-source") || "dynamic-whatsapp-link";
      link.setAttribute("href", buildWhatsappUrl(source));
      if (!link.dataset.waIntent) link.dataset.waIntent = "sales";
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener");
      link.addEventListener("click", () => {
        trackWhatsappClick(source);
      });
      link.dataset.whatsappWired = "true";
    });
  }

  window.UsittelWhatsappAds = {
    buildWhatsappUrl,
    trackWhatsappClick,
    config: whatsappConfig,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", wireWhatsappCtas);
  } else {
    wireWhatsappCtas();
  }

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver(wireWhatsappCtas);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
