export { CryptoError } from './errors.js';
export {
  constantTimeEqualText,
  dekWrapAad,
  deriveLeaseSigningKey,
  deriveSubkey,
  generateDek,
  generateKey,
  hmacSha256Hex,
  openValue,
  sealValue,
  secretEntryAad,
  sha256Hex,
  unwrapDek,
  wrapDek,
  zeroize,
  type SealedValue,
  type SecretEntryAadFields,
} from './aes.js';
export {
  createDpapiKekProvider,
  createFileKekProvider,
  createMemoryKekProvider,
  kekProviderInfo,
  resolveDefaultKekProvider,
  type KekProvider,
  type KekProviderInfo,
  type KekProviderOptions,
} from './kek.js';
