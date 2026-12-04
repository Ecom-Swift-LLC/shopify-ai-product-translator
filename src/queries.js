'use strict';

// Every Admin GraphQL operation the tool sends, in one place.

const RESOURCE_FIELDS = `
      resourceId
      translatableContent {
        key
        value
        digest
        locale
      }
      translations(locale: $locale) {
        key
        value
        outdated
      }`;

const LOCALES_QUERY = `query TranslatorLocales {
  shopLocales {
    locale
    name
    primary
    published
  }
}`;

const RESOURCES_QUERY = `query TranslatorResources($first: Int!, $after: String, $type: TranslatableResourceType!, $locale: String!) {
  translatableResources(first: $first, after: $after, resourceType: $type) {
    nodes {${RESOURCE_FIELDS}
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}`;

const RESOURCES_BY_ID_QUERY = `query TranslatorResourcesById($first: Int!, $ids: [ID!]!, $locale: String!) {
  translatableResourcesByIds(first: $first, resourceIds: $ids) {
    nodes {${RESOURCE_FIELDS}
    }
  }
}`;

const REGISTER_MUTATION = `mutation TranslatorRegister($resourceId: ID!, $translations: [TranslationInput!]!) {
  translationsRegister(resourceId: $resourceId, translations: $translations) {
    translations {
      key
    }
    userErrors {
      field
      message
      code
    }
  }
}`;

module.exports = { LOCALES_QUERY, RESOURCES_QUERY, RESOURCES_BY_ID_QUERY, REGISTER_MUTATION };
