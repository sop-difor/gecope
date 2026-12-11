// Composições — índice INCC-DI (Edge Function get-economic-indices) para atualizar o preço de
// uma cotação de mercado até a data-base (janela "Incluir item fora das tabelas").

function formatMonthYearInput(input) {
    let v = input.value.replace(/\D/g, ''); // Remove tudo que não for número
    if (v.length > 6) v = v.slice(0, 6); // Limite de 6 dígitos no máximo (MMYYYY)
    if (v.length >= 3) {
        input.value = v.slice(0, 2) + '/' + v.slice(2);
    } else {
        input.value = v;
    }
}

async function buscarIndicesAutomatico() {
    const dataIni = document.getElementById('mercado-data-ini').value.trim();
    const dataFin = document.getElementById('mercado-data-fin').value.trim();

    if (!dataIni || !dataFin) {
        alert("Preencha o mês da cotação e o mês da data-base do orçamento (MM/AAAA) antes de buscar os índices.");
        return;
    }

    const parseMesAnoStr = (str) => {
        const parts = str.split('/');
        // Lida com DD/MM/AAAA ou MM/AAAA
        if (parts.length === 3) {
            return { mes: parseInt(parts[1], 10), ano: parseInt(parts[2], 10) };
        } else if (parts.length === 2) {
            return { mes: parseInt(parts[0], 10), ano: parseInt(parts[1], 10) };
        }
        return null;
    };

    const dIni = parseMesAnoStr(dataIni);
    const dFin = parseMesAnoStr(dataFin);

    const valida = (d) => d && d.mes >= 1 && d.mes <= 12 && d.ano > 1900;
    if (!valida(dIni) || !valida(dFin)) {
        alert("Formato de data inválido. Utilize o formato MM/AAAA.");
        return;
    }

    const btn = document.getElementById('btn-buscar-incc');
    const oldHtml = btn.innerHTML;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm" role="status" aria-hidden="true"></span> Buscando...';
    btn.disabled = true;

    try {
        // fetch manual no subdomínio .functions (com a chave anon): em alguns clientes o
        // functions.invoke batia na URL principal do projeto e recebia 401.
        const urlFuncao = window.SUPABASE_URL.replace('.supabase.co', '.functions.supabase.co') + '/get-economic-indices';
        const fetchIndexFromEdge = async (mes, ano) => {
            const reqBody = { mes, ano };
            const resp = await fetch(urlFuncao, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    apikey: SUPABASE_KEY,
                    Authorization: `Bearer ${SUPABASE_KEY}`
                },
                body: JSON.stringify(reqBody)
            });
            if (!resp.ok) {
                throw new Error(`Edge function HTTP error: ${resp.status}`);
            }
            const data = await resp.json();
            if (!data) {
                throw new Error('Resposta vazia da função de índices.');
            }
            if (data.status === 'error') {
                let msg = data.message || 'erro desconhecido';
                if (data.details) msg += ` (${data.details})`;
                throw new Error(msg);
            }
            // A API às vezes devolve "12.370,360" (milhar com ponto, decimal com vírgula).
            let raw = data.valor_indice;
            if (typeof raw === 'string') raw = raw.replace(/\./g, '').replace(',', '.');
            return raw;
        };

        const [indiceIni, indiceFin] = await Promise.all([
            fetchIndexFromEdge(dIni.mes, dIni.ano),
            fetchIndexFromEdge(dFin.mes, dFin.ano)
        ]);

        const formatarIndiceBR = (valor) => {
            const num = parseFloat(valor);
            const formatted = num.toFixed(3);
            const [inteiro, decimais] = formatted.split('.');
            const inteiroFormatado = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
            return `${inteiroFormatado},${decimais}`;
        };
        const valIni = formatarIndiceBR(indiceIni);
        const valFin = formatarIndiceBR(indiceFin);
        document.getElementById('mercado-ind-ini').value = valIni;
        document.getElementById('mercado-ind-fin').value = valFin;

        // Dispara recálculo do preço retroativo diretamente
        if (typeof window.calcularPrecoRetroativo === 'function') {
            window.calcularPrecoRetroativo();
        }

        if (typeof window.calcularPrecoAdotado === 'function') {
            window.calcularPrecoAdotado();
        }

        alert("Índices INCC-DI (FGV/Ipeadata) obtidos e aplicados com sucesso!");

    } catch (err) {
        console.error("[Erro ao automatizar INCC]", err);
        alert("Não foi possível automatizar. Motivo: " + (err.message || 'Erro de conexão/API.'));
    } finally {
        btn.innerHTML = oldHtml;
        btn.disabled = false;
    }
}
