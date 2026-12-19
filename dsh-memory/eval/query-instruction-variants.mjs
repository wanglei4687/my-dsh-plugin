// MEM-QUERY-01 versioned query-instruction registry.
//
// The prefixes are evaluation candidates only. They are not production presets
// and applying them does not change document vectors, storage or defaults.
// Q5 is bounded to fixtures that carry an explicit project_decision purpose.
import { createHash } from 'node:crypto'

export const QUERY_INSTRUCTION_VARIANTS_SCHEMA_VERSION = 'query-instruction-variants-v1'
export const QUERY_INSTRUCTION_VARIANTS_VERSION = 'mem-query-01-variants-2026-12-19'
export const Q5_DECISION_PURPOSE = 'project_decision'

const definitions = [
  {
    id: 'Q0',
    prefix: '',
    role: 'control',
    status: 'control',
    requiresPurpose: null,
    description: 'Empty query prefix; current production control for the legacy document representation.',
  },
  {
    id: 'Q1',
    prefix: 'Instruct: Retrieve relevant project memories and engineering decisions\nQuery: ',
    role: 'current',
    status: 'candidate',
    requiresPurpose: null,
    description: 'Current production query prefix, reproduced to measure its known regression.',
  },
  {
    id: 'Q2',
    prefix: 'Instruct: Retrieve stored memories relevant to answering the query.\nQuery: ',
    role: 'general',
    status: 'candidate',
    requiresPurpose: null,
    description: 'General retrieval instruction that removes the project/engineering bias.',
  },
  {
    id: 'Q3',
    prefix: 'Instruct: Retrieve memories that contain information needed to answer the query, including facts, preferences, decisions, constraints and past experiences.\nQuery: ',
    role: 'answer-focused',
    status: 'candidate',
    requiresPurpose: null,
    description: 'Answer-focused instruction covering broader personal-agent memory types.',
  },
  {
    id: 'Q4',
    prefix: 'Instruct: 检索能够回答查询的相关记忆，包括事实、偏好、决策、约束和历史经验。\nQuery: ',
    role: 'chinese-instruction',
    status: 'candidate',
    requiresPurpose: null,
    description: 'Chinese-language instruction; measures instruction-language effects on identical queries.',
  },
  {
    id: 'Q5-decision-v1',
    prefix: 'Instruct: Retrieve applicable project decisions and their reasons relevant to answering the query.\nQuery: ',
    role: 'bounded-intent',
    status: 'bounded',
    requiresPurpose: Q5_DECISION_PURPOSE,
    description: 'Bounded decision-purpose instruction, permitted only for explicit project_decision fixtures.',
  },
]

export const queryInstructionVariants = Object.freeze(Object.fromEntries(definitions.map(definition => [
  definition.id,
  Object.freeze({
    ...definition,
    prefixSha256: createHash('sha256').update(definition.prefix, 'utf8').digest('hex'),
  }),
])))

export const queryInstructionVariantIds = Object.freeze(definitions.map(definition => definition.id))

export function getQueryInstructionVariant(id) {
  if (!Object.hasOwn(queryInstructionVariants, id)) {
    throw new Error('Unknown query-instruction variant: ' + String(id))
  }
  return queryInstructionVariants[id]
}

export function variantAppliesToQuery(variant, query) {
  return variant.requiresPurpose === null || query?.explicitPurpose === variant.requiresPurpose
}
