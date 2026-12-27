import type { INodeProperties } from 'n8n-workflow';

import { collectionLocator } from './shared';

const show = (operation: string[]) => ({ resource: ['file'], operation });

export const fileOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['file'] } },
		options: [
			{
				name: 'Get',
				value: 'get',
				description: "Get an uploaded file's text, page by page, with the verdict of its checks",
				action: 'Get a file',
			},
		],
		default: 'get',
	},
];

export const fileFields: INodeProperties[] = [
	collectionLocator(
		show(['get']),
		'searchFilesCollections',
		'The files collection the file was uploaded to',
	),
	{
		displayName: 'Record Key',
		name: 'recordKey',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: show(['get']) },
		placeholder: 'kDLT9jjrcAzh',
		description: 'The key of the record that holds the file',
	},
	{
		displayName: 'Options',
		name: 'fileOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['get']) },
		options: [
			{
				displayName: 'Include Full Record',
				name: 'includeRecord',
				type: 'boolean',
				default: false,
				description: 'Whether to add the whole record, with its own fields, under record',
			},
		],
	},
];
