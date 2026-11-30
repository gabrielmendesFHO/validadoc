import { useEffect, useState } from "react";
import api from "../api/client";

export default function useFilaOperacional({
  busca = "", categoria = "", processo_id = "", pagina = 1, por_pagina = 20, revisao = 0,
}) {
  const [consulta, setConsulta] = useState(null);
  const [tentativa, setTentativa] = useState(0);
  const [editais, setEditais] = useState([]);
  const chave = JSON.stringify([busca, categoria, processo_id, pagina, por_pagina, revisao, tentativa]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.get("/dashboard/fila", {
        signal: controller.signal,
        params: { busca, categoria: categoria || undefined, processo_id: processo_id || undefined, pagina, por_pagina },
      }).then(({ data }) => {
        if (controller.signal.aborted) return;
        setConsulta({ chave, dados: data });
        setEditais(data.editais);
      }).catch(error => {
        if (controller.signal.aborted) return;
        const detalhe = error.response?.data?.detail;
        setConsulta({
          chave,
          erro: typeof detalhe === "string" && detalhe.trim() ? detalhe : "Não foi possível carregar a fila.",
        });
      });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [busca, categoria, processo_id, pagina, por_pagina, chave]);

  return {
    editais,
    dados: consulta?.chave === chave ? consulta.dados : null,
    erro: consulta?.chave === chave ? consulta.erro : null,
    carregando: consulta?.chave !== chave,
    repetir: () => setTentativa(atual => atual + 1),
  };
}
