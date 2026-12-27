import type { INodeProperties } from 'n8n-workflow';

import { FILTER_OPERATORS } from '../helpers';

/** A collection chosen from the API's route listing, or typed as a path. */
export function collectionLocator(
	show: Record<string, string[]>,
	searchListMethod: string,
	description: string,
): INodeProperties {
	return {
		displayName: 'Collection',
		name: 'collection',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		description,
		displayOptions: { show },
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod, searchable: true },
			},
			{
				displayName: 'By Path',
				name: 'path',
				type: 'string',
				placeholder: 'articles',
				hint: 'Path inside the API. A nested collection includes the parent key: users/usr_8f2k1/memories',
			},
		],
	};
}

const OPERATOR_LABELS: Record<string, string> = {
	eq: 'Equals',
	ieq: 'Equals (Case-Insensitive)',
	gt: 'Greater Than',
	gte: 'Greater Than or Equal',
	lt: 'Less Than',
	lte: 'Less Than or Equal',
	in: 'In List',
	iin: 'In List (Case-Insensitive)',
	between: 'Between',
	contains: 'Contains',
	icontains: 'Contains (Case-Insensitive)',
	startswith: 'Starts With',
	istartswith: 'Starts With (Case-Insensitive)',
	endswith: 'Ends With',
	iendswith: 'Ends With (Case-Insensitive)',
	includes: 'Array Includes',
	iincludes: 'Array Includes (Case-Insensitive)',
	exists: 'Exists',
	null: 'Is Null',
};

/** Field conditions that must all hold. */
export function filtersProperty(show: Record<string, string[]>): INodeProperties {
	return {
		displayName: 'Filters',
		name: 'filters',
		type: 'fixedCollection',
		placeholder: 'Add Filter',
		typeOptions: { multipleValues: true },
		default: {},
		description:
			'Conditions on record fields; every condition must hold. Only fields the collection lists as filterable can be used.',
		displayOptions: { show },
		options: [
			{
				displayName: 'Condition',
				name: 'conditions',
				values: [
					{
						displayName: 'Field',
						name: 'field',
						type: 'string',
						default: '',
						placeholder: 'status',
						description: 'The key of the field, for example status',
					},
					{
						displayName: 'Operator',
						name: 'operator',
						type: 'options',
						default: 'eq',
						options: FILTER_OPERATORS.map((operator) => ({
							name: OPERATOR_LABELS[operator],
							value: operator,
						})),
					},
					{
						displayName: 'Value',
						name: 'value',
						type: 'string',
						default: '',
						description:
							'For In List and Between, separate values with commas. For Exists and Is Null, true or false.',
					},
					{
						displayName: 'Negate',
						name: 'negate',
						type: 'boolean',
						default: false,
						description: 'Whether to match records for which the condition does not hold',
					},
				],
			},
		],
	};
}

export const readOptionFields: INodeProperties[] = [
	{
		displayName: 'Populate',
		name: 'populate',
		type: 'string',
		default: '',
		placeholder: 'author,category.parent',
		description:
			'Reference fields to replace with the referenced records, separated by commas. Dot notation follows nested references.',
	},
	{
		displayName: 'Return Locales',
		name: 'returnLocales',
		type: 'string',
		default: '',
		placeholder: 'en,fr',
		description: 'Locales to return, separated by commas. Leave empty for all enabled locales.',
	},
	{
		displayName: 'Fallback Locales',
		name: 'fallbackLocales',
		type: 'boolean',
		default: false,
		description: 'Whether to fill a missing translation from the fallback locale chain',
	},
];

export const listOptionFields: INodeProperties[] = [
	{
		displayName: 'Search Locale',
		name: 'searchLocale',
		type: 'string',
		default: '',
		placeholder: 'en',
		description: 'Locale used for sorting and text search. Defaults to the environment default.',
	},
	{
		displayName: 'Sort',
		name: 'sort',
		type: 'string',
		default: '',
		placeholder: '-_sys.created_at,title',
		description:
			'Fields to sort by, separated by commas. Prefix a field with - for descending order.',
	},
	{
		displayName: 'Truncate Text',
		name: 'truncateText',
		type: 'number',
		default: 0,
		typeOptions: { minValue: 0 },
		description:
			'Shorten every text field of the returned records to this many characters. 0 returns the full text.',
	},
];
