import type { INodeProperties } from 'n8n-workflow';

import { collectionLocator, filtersProperty, listOptionFields, readOptionFields } from './shared';

const show = (operation: string[]) => ({ resource: ['record'], operation });

export const recordOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['record'] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				description: 'Create a record and publish it',
				action: 'Create a record',
			},
			{
				name: 'Get',
				value: 'get',
				description: 'Get one record by its key',
				action: 'Get a record',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				description: 'List records of a collection, with filters and sorting',
				action: 'Get many records',
			},
			{
				name: 'Search',
				value: 'search',
				description:
					'Find records that match a query, by text, by meaning (vector) or both (hybrid)',
				action: 'Search records',
			},
			{
				name: 'Update',
				value: 'update',
				description: 'Replace the content of a record and publish it',
				action: 'Update a record',
			},
		],
		default: 'search',
	},
];

export const recordFields: INodeProperties[] = [
	collectionLocator(
		show(['search', 'get', 'getAll']),
		'searchCollections',
		'The collection to read from',
	),
	collectionLocator(
		show(['create']),
		'searchCreatableCollections',
		'The collection to create the record in. The list shows collections this key can create records in.',
	),
	collectionLocator(
		show(['update']),
		'searchUpdatableCollections',
		'The collection of the record. The list shows collections this key can update records in.',
	),

	// ---------------- Search ----------------
	{
		displayName: 'Search Mode',
		name: 'searchMode',
		type: 'options',
		default: 'hybrid',
		displayOptions: { show: show(['search']) },
		options: [
			{
				name: 'Hybrid',
				value: 'hybrid',
				description: 'Combine text and vector search; usually the best for questions',
			},
			{
				name: 'Text',
				value: 'text',
				description: 'Full-text search on the words of the query',
			},
			{
				name: 'Vector',
				value: 'vector',
				description: 'Semantic search by meaning',
			},
			{
				name: 'Vector Boosted',
				value: 'vector_boosted',
				description: 'Text search, with matches that are close in meaning ranked higher',
			},
		],
		description:
			'How to match records. Vector, Hybrid and Vector Boosted need vector search turned on for the collection.',
	},
	{
		displayName: 'Query',
		name: 'query',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: show(['search']) },
		placeholder: 'How do I reset my password?',
		description: 'What to search for. Up to 1000 characters are used.',
	},
	{
		displayName: 'Max Results',
		name: 'maxResults',
		type: 'number',
		default: 10,
		required: true,
		typeOptions: { minValue: 1, maxValue: 100 },
		displayOptions: { show: show(['search']) },
		description: 'Max number of records to return, from 1 to 100',
	},
	filtersProperty(show(['search', 'getAll'])),
	{
		displayName: 'Options',
		name: 'searchOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['search']) },
		options: [
			{
				displayName: 'Boost Factor',
				name: 'boostFactor',
				type: 'number',
				default: 1.5,
				typeOptions: { minValue: 0, maxValue: 10, numberPrecision: 2 },
				displayOptions: { show: { '/searchMode': ['vector_boosted'] } },
				description: 'Multiplier applied to vector similarity when ranking matches',
			},
			{
				displayName: 'Boost Similarity Threshold',
				name: 'boostSimilarityThreshold',
				type: 'number',
				default: 0.6,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				displayOptions: { show: { '/searchMode': ['vector_boosted'] } },
				description: 'Minimum similarity a record needs to be boosted',
			},
			{
				displayName: 'Filter (JSON)',
				name: 'whereJson',
				type: 'json',
				default: '{}',
				description:
					'A where object as Flux accepts it, for conditions Filters cannot express (any_of, joined collections). Use either Filters or this.',
			},
			{
				displayName: 'Max Boosted Results',
				name: 'maxBoostResults',
				type: 'number',
				default: 5,
				typeOptions: { minValue: 1, maxValue: 100 },
				displayOptions: { show: { '/searchMode': ['vector_boosted'] } },
				description: 'Max number of records that can be boosted',
			},
			{
				displayName: 'Phrase Search',
				name: 'phrase',
				type: 'boolean',
				default: false,
				displayOptions: { show: { '/searchMode': ['text', 'hybrid', 'vector_boosted'] } },
				description: 'Whether to match the query as an exact phrase instead of by words',
			},
			{
				displayName: 'Similarity Threshold',
				name: 'similarityThreshold',
				type: 'number',
				default: 0.4,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				displayOptions: { show: { '/searchMode': ['vector', 'hybrid', 'vector_boosted'] } },
				description:
					'Minimum cosine similarity for a vector match. Lower it when a short query returns nothing.',
			},
			{
				displayName: 'Text Fields',
				name: 'textFields',
				type: 'string',
				default: '',
				placeholder: 'title,summary',
				displayOptions: { show: { '/searchMode': ['text', 'hybrid', 'vector_boosted'] } },
				description:
					'Fields to search by text, separated by commas. Leave empty to search every text-searchable field.',
			},
			{
				displayName: 'Text Threshold',
				name: 'textThreshold',
				type: 'number',
				default: 1,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				displayOptions: { show: { '/searchMode': ['text', 'hybrid', 'vector_boosted'] } },
				description: 'Text match threshold. 1 matches words exactly; lower values tolerate typos.',
			},
			{
				displayName: 'Text Weight',
				name: 'textWeight',
				type: 'number',
				default: 0.4,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				displayOptions: { show: { '/searchMode': ['hybrid'] } },
				description: 'Weight of the text score in hybrid ranking',
			},
			{
				displayName: 'Top K',
				name: 'topK',
				type: 'number',
				default: 10,
				typeOptions: { minValue: 1, maxValue: 100 },
				displayOptions: { show: { '/searchMode': ['vector', 'hybrid', 'vector_boosted'] } },
				description: 'Number of nearest neighbours taken from the vector index',
			},
			{
				displayName: 'Vector Fields',
				name: 'vectorFields',
				type: 'string',
				default: '',
				placeholder: 'body',
				displayOptions: { show: { '/searchMode': ['vector', 'hybrid', 'vector_boosted'] } },
				description:
					'Vectorized fields to search, separated by commas. Leave empty to search all of them.',
			},
			{
				displayName: 'Vector Weight',
				name: 'vectorWeight',
				type: 'number',
				default: 0.6,
				typeOptions: { minValue: 0, maxValue: 1, numberPrecision: 2 },
				displayOptions: { show: { '/searchMode': ['hybrid'] } },
				description: 'Weight of the vector score in hybrid ranking',
			},
			...readOptionFields,
			...listOptionFields,
		],
	},

	// ---------------- Get ----------------
	{
		displayName: 'Record Key',
		name: 'recordKey',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: show(['get', 'update']) },
		placeholder: 'dw2qC5qRwxuZ',
		description: 'The key of the record',
	},
	{
		displayName: 'Options',
		name: 'getOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['get']) },
		options: [...readOptionFields],
	},

	// ---------------- Get Many ----------------
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		displayOptions: { show: show(['getAll']) },
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		default: 50,
		typeOptions: { minValue: 1 },
		displayOptions: { show: { ...show(['getAll']), returnAll: [false] } },
		description: 'Max number of results to return',
	},
	{
		displayName: 'Options',
		name: 'getAllOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['getAll']) },
		options: [...readOptionFields, ...listOptionFields],
	},

	// ---------------- Create / Update ----------------
	{
		displayName: 'Record Data (JSON)',
		name: 'data',
		type: 'json',
		default: '{}',
		required: true,
		displayOptions: { show: show(['create', 'update']) },
		description:
			'The record content as a JSON object that matches the collection schema. An update replaces the whole content, so send every field.',
	},
	{
		displayName: 'Options',
		name: 'createOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['create']) },
		options: [
			{
				displayName: 'External Key',
				name: 'key',
				type: 'string',
				default: '',
				description:
					'Your own identifier for the record. A second create with the same key fails instead of creating a duplicate.',
			},
		],
	},
	{
		displayName: 'Options',
		name: 'revisionOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['update']) },
		options: [
			{
				displayName: 'Expected Revision',
				name: 'expectedRevision',
				type: 'string',
				default: '',
				description:
					'Update only if the record is still at this revision (the _sys.revision of the record you read). Prevents overwriting a change made in between.',
			},
		],
	},
];
