// Testes do motor de cálculo das Composições (composicoes_motor.js).
// Rodar: node --test modules/composicoes/composicoes_motor.test.js   (sem dependências)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const janela = {};
vm.runInNewContext(fs.readFileSync(__dirname + '/composicoes_motor.js', 'utf8'), { window: janela });
const M = janela.ComposicoesMotor;
// Arrays e objetos vêm de outro contexto (vm): converte para comparar com deepEqual.
const plain = v => JSON.parse(JSON.stringify(v));

const item = (grupo, preco, coeficiente, extra = {}) => ({
  fonte: 'SEINFRA', versao: '28.1', referencia: 'Desonerada', codigo: 'I0001',
  descricao: 'ITEM', unidade: 'UN', grupo, preco, coeficiente, ...extra
});

test('num aceita número, formato brasileiro e vazio', () => {
  assert.equal(M.num(12.5), 12.5);
  assert.equal(M.num('22,29'), 22.29);
  assert.equal(M.num('1.234,56'), 1234.56);
  assert.equal(M.num('1234.56'), 1234.56);
  assert.equal(M.num('27,62%'), 27.62);
  assert.equal(M.num(''), 0);
  assert.equal(M.num(null), 0);
  assert.equal(M.num('abc'), 0);
});

test('arred2 arredonda meio para cima, sem ruído de ponto flutuante', () => {
  assert.equal(M.arred2(1.005), 1.01);
  assert.equal(M.arred2(2.675), 2.68);
  assert.equal(M.arred2(10.004), 10);
  assert.equal(M.arred2(0.125), 0.13);
});

test('normalizarGrupo une os rótulos da SOP e as chaves das composições próprias', () => {
  assert.equal(M.normalizarGrupo('MÃO DE OBRA'), 'MAO_DE_OBRA');
  assert.equal(M.normalizarGrupo('MAO_DE_OBRA'), 'MAO_DE_OBRA');
  assert.equal(M.normalizarGrupo('MÃO_DE_OBRA'), 'MAO_DE_OBRA');
  assert.equal(M.normalizarGrupo('SERVIÇOS'), 'SERVICO');
  assert.equal(M.normalizarGrupo('SERVICO'), 'SERVICO');
  assert.equal(M.normalizarGrupo('MATERIAIS'), 'MATERIAL');
  assert.equal(M.normalizarGrupo('ENCARGOS COMPLEMENTARES'), 'ENCARGOS');
  assert.equal(M.normalizarGrupo(''), 'MATERIAL');
  assert.equal(M.normalizarGrupo(undefined), 'MATERIAL');
});

test('regra (b): soma sem arredondar e arredonda só o custo unitário', () => {
  // 3 × 0,333 = 0,999 → por item arredondado daria 1,00 × 3 = 3,00; sem arredondar, 2,997 → 3,00
  // Caso que separa as regras: 0,004 × 3 itens = 0,012 (sem arredondar) vs 0,00 (por item).
  const itens = [item('MATERIAL', 0.004, 1), item('MATERIAL', 0.004, 1), item('MATERIAL', 0.004, 1)];
  const r = M.calcularTotais(itens, 0, 0);
  assert.equal(r.custoUnitario, 0.01);
  assert.ok(Math.abs(r.custoDireto - 0.012) < 1e-12);
});

test('BDI incide sobre o custo direto e o desconto sobre o total com BDI', () => {
  const r = M.calcularTotais([item('MATERIAL', 100, 1)], '22,29', '27,62');
  // 100 × 1,2229 = 122,29 ; 122,29 × (1 − 0,2762) = 88,513502 → 88,51
  assert.ok(Math.abs(r.valorBDI - 22.29) < 1e-9);
  assert.ok(Math.abs(r.totalComBDI - 122.29) < 1e-9);
  assert.ok(Math.abs(r.valorDesconto - 33.776498) < 1e-9);
  assert.equal(r.custoUnitario, 88.51);
});

test('BDI e desconto ausentes valem zero (composições SOP gravam null)', () => {
  const r = M.calcularTotais([item('MÃO DE OBRA', 15.37, 2.5)], null, undefined);
  assert.equal(r.custoUnitario, 38.43); // 38,425 → 38,43
});

test('grupos saem na ordem padrão, com rótulo e índice original de cada item', () => {
  const itens = [
    item('SERVIÇOS', 10, 1),
    item('MATERIAL', 5, 2),
    item('MAO_DE_OBRA', 20, 0.5),
    item('MÃO DE OBRA', 30, 1),
    item('ENCARGOS COMPLEMENTARES', 1, 1)
  ];
  const r = M.calcularTotais(itens, 0, 0);
  assert.deepEqual(plain(r.grupos.map(g => g.chave)), ['MAO_DE_OBRA', 'MATERIAL', 'SERVICO', 'ENCARGOS']);
  assert.deepEqual(plain(r.grupos.map(g => g.rotulo)), ['MÃO DE OBRA', 'MATERIAIS', 'SERVIÇOS', 'ENCARGOS COMPLEMENTARES']);
  assert.deepEqual(plain(r.grupos[0].linhas.map(l => l.indice)), [2, 3]);
  assert.equal(r.grupos[0].subtotal, 40);
  assert.equal(r.custoDireto, 61);
});

test('lista vazia ou inválida dá zero', () => {
  assert.equal(M.calcularTotais([], 10, 10).custoUnitario, 0);
  assert.equal(M.calcularTotais(null).custoUnitario, 0);
});

test('normalizarItem converte texto em número e preserva campos extras', () => {
  const n = M.normalizarItem({ preco: '1.234,50', coeficiente: '0,5', grupo: 'SERVIÇOS', retroativo: { indIni: '1,000' } });
  assert.equal(n.preco, 1234.5);
  assert.equal(n.coeficiente, 0.5);
  assert.equal(n.grupo, 'SERVICO');
  assert.deepEqual(plain(n.retroativo), { indIni: '1,000' });
});

test('classificarGrupo reconhece mão de obra pela descrição sem confundir "INSUMO"', () => {
  assert.equal(M.classificarGrupo({ tipo: 'INSUMO', descricao: 'CIMENTO PORTLAND' }), 'MATERIAL');
  assert.equal(M.classificarGrupo({ tipo: 'INSUMO', descricao: 'SERVENTE' }), 'MAO_DE_OBRA');
  assert.equal(M.classificarGrupo({ tipo: 'INSUMO', descricao: 'PEDREIRO COM ENCARGOS' }), 'MAO_DE_OBRA');
  assert.equal(M.classificarGrupo({ categoria: 'EQUIPAMENTO', descricao: 'BETONEIRA' }), 'EQUIPAMENTOS');
  assert.equal(M.classificarGrupo({ tipo: 'MO', descricao: 'X' }), 'MAO_DE_OBRA');
});

test('verificarConsistencia aponta mistura de encargos e de versões', () => {
  assert.deepEqual(plain(M.verificarConsistencia([item('MATERIAL', 1, 1), item('MATERIAL', 2, 1)])), []);

  const misto = M.verificarConsistencia([
    item('MATERIAL', 1, 1),
    item('MATERIAL', 1, 1, { referencia: 'Onerada' })
  ]);
  assert.deepEqual(plain(misto.map(a => a.tipo)), ['encargos']);

  const versoes = M.verificarConsistencia([
    item('MATERIAL', 1, 1, { versao: '27' }),
    item('MATERIAL', 1, 1, { versao: '28' })
  ]);
  assert.deepEqual(plain(versoes.map(a => a.tipo)), ['versao']);
  assert.equal(versoes[0].fonte, 'SEINFRA');
});

test('cotação de mercado e outras fontes não entram na checagem de versão', () => {
  const r = M.verificarConsistencia([
    item('MATERIAL', 1, 1),
    item('MATERIAL', 1, 1, { fonte: 'MERCADO', versao: 'DEZ. DE 2026', referencia: 'COTAÇÃO' }),
    item('MATERIAL', 1, 1, { fonte: 'OUTRAS', versao: 'MANUAL', referencia: 'MANUAL' })
  ]);
  assert.deepEqual(plain(r), []);
});

test('verificarConsistencia aponta coeficiente e preço suspeitos', () => {
  // Caso real ("CXXXX"): item em % com coeficiente 100.
  const pct = M.verificarConsistencia([item('MATERIAL', 3159.01, 100, { unidade: '%', codigo: 'COTAÇÃO' })]);
  assert.deepEqual(plain(pct.map(a => a.tipo)), ['coeficiente']);
  assert.equal(pct[0].indice, 0);

  assert.deepEqual(plain(M.verificarConsistencia([item('MATERIAL', 10, 0)]).map(a => a.tipo)), ['coeficiente']);
  assert.deepEqual(plain(M.verificarConsistencia([item('MATERIAL', 0, 1)]).map(a => a.tipo)), ['preco']);
  // % com coeficiente até 1 e unidades comuns com coeficiente alto não geram aviso.
  assert.deepEqual(plain(M.verificarConsistencia([item('MATERIAL', 10, 0.5, { unidade: '%' }), item('MATERIAL', 1, 250, { unidade: 'KG' })])), []);
});

test('rotuloOrigem descreve fonte, versão e encargos', () => {
  assert.equal(M.rotuloOrigem({ fonte: 'SEINFRA', versao: '28', referencia: 'Onerada' }), 'SEINFRA 28 · onerada');
  assert.equal(M.rotuloOrigem({ fonte: 'SEINFRA', versao: 'Tabela 028', referencia: 'Desonerada' }), 'SEINFRA 028 · desonerada');
  assert.equal(M.rotuloOrigem({ fonte: 'SINAPI', versao: 'JAN/2026', referencia: '' }), 'SINAPI JAN/2026 · onerada');
  assert.equal(M.rotuloOrigem({ fonte: 'ORSE', versao: 'MAR/2025', referencia: 'Desonerada' }), 'ORSE MAR/2025');
  assert.equal(M.rotuloOrigem({ fonte: 'MERCADO', versao: 'COTAÇÃO' }), 'Cotação de mercado');
  assert.equal(M.rotuloOrigem({ fonte: 'OUTRAS' }), 'Outra fonte');
});
