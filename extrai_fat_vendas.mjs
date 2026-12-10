#!/usr/bin/env node
/**
 * extrai_fat_vendas.mjs — FONTE ÚNICA do faturamento mensal (unificação 30/09/2026).
 *
 * PROBLEMA: o financeiro coletava o faturamento do ERP por conta própria (coleta_amgomes_mensal),
 * enquanto o dashboard de VENDAS coleta o MESMO número. Como cada um fotografa o mês corrente em
 * horário diferente, o mês em curso divergia entre os painéis (fechados sempre batiam). Não era erro
 * de método — era timing de dois coletores independentes.
 *
 * FIX: o Vendas já publica `const fatMensal = {...}` no dashboard_amgomes.html (atual=2026, anterior=2025,
 * Venda Líquida líquida do cliente 8). Este script LÊ esse literal (arquivo local, mesma máquina) e grava
 * fat_2026.json / fat_2025.json no formato que o build_financeiro espera. Assim os dois painéis mostram
 * EXATAMENTE o mesmo faturamento (fonte única) e o financeiro não raspa mais o ERP p/ isso.
 *
 * Uso: node extrai_fat_vendas.mjs
 * Exit: 0 = fat_2026.json + fat_2025.json gravados e validados.
 *       3 = não deu p/ extrair/validar → o .sh cai no FALLBACK (coleta_amgomes_mensal incremental).
 *
 * OBS: a SAZONALIDADE (curva 2025 out-dez) continua vindo de fat_2025_full.json (12 meses); o fatMensal
 * do Vendas só tem os meses decorridos do ano. Este script NÃO toca fat_2025_full.json.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const DIR = path.dirname(fileURLToPath(import.meta.url));
const VENDAS_HTML = "/Users/elkgomes/Desktop/claude/dashboard-equipe/dashboard_amgomes.html";
const LOJAS = ["L1", "L3", "L4", "L5", "L6"];
const LOJAS_OBRIG = ["L1", "L3", "L4", "L5"];   // L6 (Express) nasce em 16/11/2026: meses zerados antes disso são normais
const log = m => process.stderr.write(`[extrai-fat] ${m}\n`);

function arrOf(bloco, loja) {
  const m = bloco.match(new RegExp(loja + "\\s*:\\s*\\[([-0-9,\\s]+)\\]"));
  if (!m) return null;
  return m[1].split(",").map(s => s.trim()).filter(s => s !== "").map(Number);
}
function subbloco(txt, chave) {
  // pega o {...} de atual: / anterior: (até o fechamento do objeto — o próximo "}" seguido de , ou })
  const i = txt.indexOf(chave);
  if (i < 0) return null;
  const abre = txt.indexOf("{", i);
  if (abre < 0) return null;
  let depth = 0;
  for (let j = abre; j < txt.length; j++) {
    if (txt[j] === "{") depth++;
    else if (txt[j] === "}") { depth--; if (depth === 0) return txt.slice(abre, j + 1); }
  }
  return null;
}

try {
  const html = fs.readFileSync(VENDAS_HTML, "utf8");
  const m = html.match(/const\s+fatMensal\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!m) { log("literal fatMensal não encontrado no dashboard_amgomes.html"); process.exit(3); }
  const obj = m[1];
  const anoAtual = Number((obj.match(/anoAtual\s*:\s*(\d{4})/) || [])[1]);
  const anoAnt = Number((obj.match(/anoAnterior\s*:\s*(\d{4})/) || [])[1]);
  const bAtual = subbloco(obj, "atual:");
  const bAnt = subbloco(obj, "anterior:");

  // ── ANO FECHADO VEM DO ARQUIVO PERMANENTE, NÃO DO BLOCO TRUNCADO (10/12/2026) ──────────────
  // O `anterior` do fatMensal é cortado no nº de meses JÁ DECORRIDOS do ano corrente (.slice(0,n)).
  // Em janeiro isso são 1-2 meses: este script gravava fat_<ano anterior>.json com 1 mês POR CIMA
  // dos 12 que estavam lá — e como fat_*.json está no .gitignore, era a única cópia. O dashboard
  // de vendas agora publica `const FAT_HISTORICO` (espelho de fat_historico.json) com cada ano
  // civil FECHADO inteiro; quando o ano anterior está lá, é dele que o financeiro lê.
  let histAnos = {};
  try {
    const mh = html.match(/const\s+FAT_HISTORICO\s*=\s*(\{[\s\S]*?\});/);
    if (mh) histAnos = JSON.parse(mh[1]);
  } catch (e) { log("FAT_HISTORICO ilegível (" + e.message + ") — seguindo com o bloco `anterior`"); }
  if (!anoAtual || !anoAnt || !bAtual || !bAnt) { log("cabeçalho/blocos atual|anterior incompletos"); process.exit(3); }

  function montar(bloco, ano) {
    const out = { ano, meses: null, L5: null, L4: null, L1: null, L3: null, L6: null };
    let n = null;
    for (const L of LOJAS) {
      const a = arrOf(bloco, L);
      if (!a || !a.length) { log(`${ano}: loja ${L} sem array`); return null; }
      if (n === null) n = a.length; else if (a.length !== n) { log(`${ano}: ${L} tem ${a.length} meses, esperado ${n}`); return null; }
      out[L] = a;
    }
    out.meses = Array.from({ length: n }, (_, i) => i + 1);
    // validação de sanidade: todo mês fechado > 0 (o corrente pode ser pequeno mas > 0)
    for (const L of LOJAS_OBRIG) if (out[L].some((v, i) => !(v > 0))) { log(`${ano}: ${L} tem mês <=0 (${out[L].join(",")})`); return null; }
    return out;
  }

  const f26 = montar(bAtual, anoAtual);
  let f25 = montar(bAnt, anoAnt);
  if (!f26 || !f25) process.exit(3);
  if (f26.meses.length !== f25.meses.length) { log("atual e anterior com nº de meses diferente"); process.exit(3); }

  // Ano anterior FECHADO e arquivado → usa os 12 meses do arquivo, não o recorte do painel.
  const regAnt = histAnos[String(anoAnt)];
  let fonteAnt = "bloco `anterior` do fatMensal";
  if (regAnt && Array.isArray(regAnt.L1) && regAnt.L1.length === 12) {
    const cheio = { ano: anoAnt, meses: regAnt.meses || Array.from({ length: 12 }, (_, i) => i + 1) };
    for (const L of LOJAS) cheio[L] = (regAnt[L] || Array(12).fill(0)).slice(0, 12);
    f25 = cheio;
    fonteAnt = "FAT_HISTORICO (ano fechado, 12 meses)";
    // fat_<ano>_full.json é o que o build usa para a SAZONALIDADE do Q4. Antes só existia o
    // fat_2025_full.json, feito à mão uma vez; agora cada ano fechado gera o seu sozinho.
    fs.writeFileSync(path.join(DIR, `fat_${anoAnt}_full.json`), JSON.stringify(cheio));
  }

  fs.writeFileSync(path.join(DIR, `fat_${anoAtual}.json`), JSON.stringify(f26));
  fs.writeFileSync(path.join(DIR, `fat_${anoAnt}.json`), JSON.stringify(f25));
  log(`OK: fat_${anoAtual}.json (${f26.meses.length}m, set L1=${f26.L1[8] ?? "?"}) + fat_${anoAnt}.json (${f25.meses.length}m, fonte: ${fonteAnt}) — fonte ÚNICA = Vendas`);
  process.exit(0);
} catch (e) {
  log("FALHA: " + (e.message || e));
  process.exit(3);
}
