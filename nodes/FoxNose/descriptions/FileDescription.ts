import type { INodeProperties } from 'n8n-workflow';

import { MAX_WAIT_SECONDS, POLL_INTERVAL_SECONDS } from '../uploads';
import { collectionLocator } from './shared';

const show = (operation: string[]) => ({ resource: ['file'], operation });

const waitOption = (description: string): INodeProperties => ({
	displayName: 'Wait for Check (Seconds)',
	name: 'waitSeconds',
	type: 'number',
	default: 0,
	typeOptions: { minValue: 0, maxValue: MAX_WAIT_SECONDS },
	description: `${description} The status is read every ${POLL_INTERVAL_SECONDS} seconds, and each read counts as one retrieval. The wait applies to each input item. 0 returns at once. For longer checks, use a Wait node and File > Get Upload Status.`,
});

export const fileOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['file'] } },
		options: [
			{
				name: 'Create Upload Link',
				value: 'createUploadLink',
				description:
					'Create a link where someone can upload files into a collection owned by a parent record',
				action: 'Create an upload link',
			},
			{
				name: 'Get',
				value: 'get',
				description: "Get an uploaded file's text, page by page, with the verdict of its checks",
				action: 'Get a file',
			},
			{
				name: 'Get Upload Status',
				value: 'getUploadStatus',
				description: 'Get the status of an upload and, once it is ready, the key of its record',
				action: 'Get the status of an upload',
			},
			{
				name: 'Upload',
				value: 'upload',
				description: 'Upload a file from binary data to be checked and stored',
				action: 'Upload a file',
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
	collectionLocator(
		show(['upload']),
		'searchUploadableCollections',
		'A files collection owned by a parent record. The path includes the key of the record that will own the file.',
	),
	collectionLocator(
		show(['getUploadStatus']),
		'searchFilesCollections',
		'The files collection the upload went to, with the same path that was used for the upload',
	),
	collectionLocator(
		show(['createUploadLink']),
		'searchLinkableCollections',
		'A files collection owned by a parent record. The path includes the key of the record that will own the uploaded files.',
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
	{
		displayName: 'Input Binary Field',
		name: 'binaryPropertyName',
		type: 'string',
		default: 'data',
		required: true,
		displayOptions: { show: show(['upload']) },
		hint: 'The name of the input binary field that holds the file',
	},
	{
		displayName: 'Options',
		name: 'uploadOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['upload']) },
		options: [
			{
				displayName: 'File Name',
				name: 'fileName',
				type: 'string',
				default: '',
				description: 'The name to store the file under. Defaults to the name in the binary data.',
			},
			waitOption('How long to wait for the check before returning.'),
		],
	},
	{
		displayName: 'Upload ID',
		name: 'uploadId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: show(['getUploadStatus']) },
		placeholder: 'up_eu1_3f9a1c52d8b04e7aa1c6b2d4e8f09a31',
		description: 'The upload_id returned by Upload or Create Upload Link',
	},
	{
		displayName: 'Options',
		name: 'statusOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['getUploadStatus']) },
		options: [waitOption('How long to wait while the file is still being checked.')],
	},
	{
		displayName: 'Options',
		name: 'linkOptions',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		displayOptions: { show: show(['createUploadLink']) },
		options: [
			{
				displayName: 'Allowed File Kinds',
				name: 'allowedKinds',
				type: 'multiOptions',
				default: [],
				options: [
					{ name: 'Document', value: 'document' },
					{ name: 'Image', value: 'image' },
				],
				description:
					'Accept only these kinds of file, within what the collection allows. Leave empty for every kind the collection allows.',
			},
			{
				displayName: 'Max Files',
				name: 'maxFiles',
				type: 'number',
				default: 1,
				typeOptions: { minValue: 1 },
				description: "How many files the link accepts, up to the collection's limit",
			},
		],
	},
];
