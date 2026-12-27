import type {
	ICredentialDataDecryptedObject,
	ICredentialTestRequest,
	ICredentialType,
	IHttpRequestOptions,
	INodeProperties,
	Icon,
} from 'n8n-workflow';

import { authenticateFluxRequest } from '../nodes/FoxNose/auth';

export class FoxNoseFluxApi implements ICredentialType {
	name = 'foxNoseFluxApi';

	displayName = 'FoxNose Flux API';

	icon: Icon = { light: 'file:foxnose.svg', dark: 'file:foxnose.dark.svg' };

	documentationUrl = 'https://foxnose.net/docs/flux-api/v1/authentication';

	properties: INodeProperties[] = [
		{
			displayName:
				'Use a dedicated Flux API key for n8n, limited to the APIs and collections this workflow needs. For unattended workflows, set the organization spend cap.',
			name: 'notice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Flux Base URL',
			name: 'baseUrl',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'https://7c9h4pwu.fxns.io',
			description: 'The address of your FoxNose environment: https://<environment key>.fxns.io',
		},
		{
			displayName: 'API Prefix',
			name: 'apiPrefix',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'blog',
			description: 'The prefix of the Flux API, the first segment of every route of the API',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			default: 'simple',
			options: [
				{
					name: 'Simple',
					value: 'simple',
					description: 'Send the key pair in the Authorization header',
				},
				{
					name: 'Bearer Token',
					value: 'bearer',
					description: 'Send an fxk_ bearer token issued for a Flux API key',
				},
				{
					name: 'Secure (Signed Requests)',
					value: 'secure',
					description:
						'Sign each request with the private key; the private key itself is never sent',
				},
			],
		},
		{
			displayName: 'Public Key',
			name: 'publicKey',
			type: 'string',
			default: '',
			required: true,
			displayOptions: { show: { authentication: ['simple', 'secure'] } },
			description: 'The public_key of the Flux API key, exactly as it was issued',
		},
		{
			displayName: 'Private Key',
			name: 'privateKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			displayOptions: { show: { authentication: ['simple', 'secure'] } },
			description: 'The secret_key of the Flux API key, exactly as it was issued',
		},
		{
			displayName: 'Bearer Token',
			name: 'bearerToken',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			displayOptions: { show: { authentication: ['bearer'] } },
			placeholder: 'fxk_...',
			description: 'The fxk_ bearer token issued for the Flux API key',
		},
	];

	authenticate = async (
		credentials: ICredentialDataDecryptedObject,
		requestOptions: IHttpRequestOptions,
	): Promise<IHttpRequestOptions> => await authenticateFluxRequest(credentials, requestOptions);

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{ $credentials.baseUrl.trim().replace(/\\/+$/, "") }}',
			url: '=/{{ $credentials.apiPrefix.trim().replace(/^\\/+|\\/+$/g, "") }}/_router',
			method: 'GET',
		},
		rules: [
			{
				type: 'responseCode',
				properties: {
					value: 404,
					message:
						'The API prefix was not found, or route listing is turned off for this API. Check the API prefix.',
				},
			},
		],
	};
}
