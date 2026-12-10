import { describe, test, expect } from "@jest/globals";
import tls from "node:tls";
import {
	describeSmtpCaCertificate,
	getSmtpTrustedCertificates,
	normalizeSmtpCaCertificate,
} from "../smtpCa";

// Public certificates only, generated for these tests and valid for 100 years
const CA = `-----BEGIN CERTIFICATE-----
MIIDBzCCAe+gAwIBAgIUZdynpWGJlSAUpOjM+FujSoTgpr0wDQYJKoZIhvcNAQEL
BQAwEjEQMA4GA1UEAwwHVGVzdCBDQTAgFw0yNjEyMDcxNDE5MzZaGA8yMTI2MTEx
MzE0MTkzNlowEjEQMA4GA1UEAwwHVGVzdCBDQTCCASIwDQYJKoZIhvcNAQEBBQAD
ggEPADCCAQoCggEBAJwMkLOzBDawoD8nbhDJpn5Js6gM7oJLNEK266C8iulKzzwy
ROBj368NG7L3U4kGA5So63dM6Ftgonc7g/Aeo9j/ZMM8NSZHWA7O2V78LoX5I3xo
fI44tUR6tERyP7jEUvlQ+sUMPRgRJknzuKb2N/yzQ3Wxhb5oiOhPjynvNSBXy9bd
IugqtSQSCHvcmv43mkNFRRgNNsmlpMmvAaHWjgzYfWOFs8vEmg21jJK+Y5tY9YM1
0pMgfzF3jIeri182Z72j53f3CbkjnPzc3R+xRrDT18PCWeLsKehlpyB7KnaNAyi3
2siH2IQAbTmPoqhgNNQF0tEVcns/yuXYTzBXLF0CAwEAAaNTMFEwHQYDVR0OBBYE
FKMQo5OTPiG0TIcxEKgN34Z1Zyt+MB8GA1UdIwQYMBaAFKMQo5OTPiG0TIcxEKgN
34Z1Zyt+MA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBABt3+qaF
oKXv09Bj9dkZz+WJKTZLVXkUJd/cYrppnoVHMwGaUFrWVDZard8YZip/3XS88Fdh
7Kc+pooQtsvQiqPYlUUbkooKu7M+mqqSdnqnT7J+Iqg8ue8qzeorNt58C7NtyO/M
9KhpBHgo/Ksg/LTPVRktNk9moWODfLV2MWxdV5n0/MEidtWOMH6EpDgEvsimDkJ8
ib0/xVBAjqI0grMu/On6JYfdIjfhSUbGxkCf16yDOhwnkl9sUUUfVVJTnP1RIQdQ
XrCR5jtWlMd/Fnpa+7L7ktn/Od9ijCNeCsuvwG3APY6Z07h2QxVx/l4UyBoCEMZM
4rNckg14wjhY0ew=
-----END CERTIFICATE-----
`;

// Signed by CA, names mail.test, localhost and 127.0.0.1
const SERVER = `-----BEGIN CERTIFICATE-----
MIIDKjCCAhKgAwIBAgIUUdpeviEO0In1oEnrXNmnh9Z53p4wDQYJKoZIhvcNAQEL
BQAwEjEQMA4GA1UEAwwHVGVzdCBDQTAgFw0yNjEyMDcxNDE5MzZaGA8yMTI2MTEx
MzE0MTkzNlowFDESMBAGA1UEAwwJbWFpbC50ZXN0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAtyHhkewG/2QiU0Jc0Ot54BPxaygF4qz25zJ0ZK/k62cH
L6O0ojHnxS3QJ9RGHUjXiohvWDQEzhPgArlMZRL7bmneAJ+/I2kGn8W7D6ZoOXqy
fc2j8DX3hN9Sf2+eD7B4BB68L4Y/0bOHLmOvZ3KQlwa8S5+ozfBV+lT5Kl3FuuxP
YFv8PeSHbkDKPbuYS7k5JvNCdSisKhCv+2UhNjnfSqrZHvYqcAPLkWistL9ixiUo
02K9ocf4VsyZ0do/3K6l9n+Qd0ttsGMC+VR8pyz6KQUSv/kGW+fmivN1sVWxAwdg
XT4aPxLaGkyCYuV+YnPR87SLDYV+5Ga9YR0dWuAYdwIDAQABo3QwcjAlBgNVHREE
HjAcggltYWlsLnRlc3SCCWxvY2FsaG9zdIcEfwAAATAJBgNVHRMEAjAAMB0GA1Ud
DgQWBBQdb4o4MU/aUUQKCKLDM+QYV7NgDDAfBgNVHSMEGDAWgBSjEKOTkz4htEyH
MRCoDd+GdWcrfjANBgkqhkiG9w0BAQsFAAOCAQEAUZAvsAGJ91pAXzgxj4hdUdJz
MCyWhbJ5UVf98HOCh8wA437Z/au2m/9nTibz97DzcQRdxnXLnrJQfXl3rLe8akG4
fnKn1yb8BGe+5unCWCZx1rD/1QvuCHRds8BKH2Il5kEQ7D2vl9MvpAoTMk+/WbZk
+CVIl5jenpPFlY9PghJINLF+TUPl9+LwA4grdnBVN8KxOK5t7BVtrg/iK2NkvUlR
/PWxtQ+mkbjMSyXA5eikDPWVn6c47bTNuI26vK52cPNT6flVFHjXzQiEBX9DEYCR
JT53tJ5UGteavaVITm0meYQ6D6zin6SQ0JqEtEEELU8sf1FCTyr3cCnuWlMq0g==
-----END CERTIFICATE-----
`;

// A second chain: root, intermediate, and a server certificate for mail.test
const ROOT = `-----BEGIN CERTIFICATE-----
MIIC6jCCAdKgAwIBAgIUMd4X7gh3HYVadOVjBRcVVNIFxpUwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIwODE3MzIxNloYDzIxMjYx
MTE0MTczMjE2WjAUMRIwEAYDVQQDDAlUZXN0IFJvb3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCpeCtoLAxgsFkIgXX7LRlvOEftdhPgCqRm8wxNDCEq
PTqk+f41nqLMdgOVdreFffuLAb7LKL9dYuGkFLvJ8ly6j0PaLqN0jI868svdx51b
YeDdBdOVVQavxnfDXncYeh6i9UymBHxO4RQUHKYuEiApjBFpIstePzfvwLWjHIdc
1rJpRqQpec4GV9wAfiy5lH3eRMqtdaImRVBoEnoN9+EAwffipk/tPCnDbuhR5l6T
ONy9/CfKaPI3GsApWZHgJZhqgVLrN9fNoe0p8FNW2feDI5VHCcs8kDn3wvDcz6Dl
evp56oC6Fw90s0FpTPU5tz7QTTxxojnTlh0821q55xi/AgMBAAGjMjAwMA8GA1Ud
EwEB/wQFMAMBAf8wHQYDVR0OBBYEFGMjThC5JPvtZObG25MLX7D/P7/sMA0GCSqG
SIb3DQEBCwUAA4IBAQCZQviTTAZxudUzzQ2IZRz8m+bpVlLg/gl0P3iZlAg5vnWA
2RScAzFZ9w4raHsFGAL6N5LNV5bC/6zJw6h3IG5RSqV+qQjec2ANhhqv7m4w0thI
ohgMOUQHGJX3GJYiEHBesaId7L88t4UW+O38PK+mcY60Weuc4xdEJ81I57QbCeIp
qVhjAhthBR2ZRzFMSIOHaO6wUXvQ7ilaCzEGa5Kwg7mdr1BsdeNbtqsbYR75lJVZ
pKhNZlM2VwbugRkQqoFYN8GqreJlMoRG6JkrpbjfCIww9ouqEj6LllexCOnDAaMm
bvsKG98U8Ttzo+qr5zi8c7lTTgEO1e16uG/0vYvR
-----END CERTIFICATE-----
`;

const INTERMEDIATE = `-----BEGIN CERTIFICATE-----
MIIDEzCCAfugAwIBAgIUFtvPhkIPg2IuC/0tk/UvHdXRQR0wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIwODE3MzIxNloYDzIxMjYx
MTE0MTczMjE2WjAcMRowGAYDVQQDDBFUZXN0IEludGVybWVkaWF0ZTCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAM9v4BGAxMLdOnLFibeApgpVPf+hKLEo
AzPQ9n67TgpsHwVs6453CsZOV6kdaPKrPgSJeqLLJE4VFJCJSBiWOilz6kQsZWhs
7DK8+YlvO9C2ES51J7Xj7XmEvAVGtXz1p/3+NTiEWWxp+mmkH17n3d7+lSRCSAUV
yu+X00AAXJKRZ38zYLvfcbL3WcOSe5+co0gHpS9R6qDQ9q0ei/GCjfqyoUUcqsWn
qUVlLSdX6jVNuBCvQPHp2QN0V+3fO0YZJhiItg5D9evFH/k99Yl9YD38E7XWIhYI
6enMRTM4EDto0TM2WQEeBilrDDH1GiGMjvDB5Fj0qIAHFRKSKTnDu0cCAwEAAaNT
MFEwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUoHX7UGlmsr8jXn7zDM5u9aMu
yrQwHwYDVR0jBBgwFoAUYyNOELkk++1k5sbbkwtfsP8/v+wwDQYJKoZIhvcNAQEL
BQADggEBAGd29Skh2FqFETqnHr73sVslGb8xeH1Iebg1BmfV7jXw6KqFEaWpEshN
WWeZ6mthUydRKzFjsPBcxinmYFKmXt0oX7LSdo5JFAKcej9rUaRFXZed89u1oBUf
HlM0QTHq/mCLC0xM/ydZHquG3V6oYFRnjKy+Vi2MU9UP6KmV3aB0fGVd/EiIgwyn
CeaYZU5lA8APEge6xGlmV0hPwf4ERba6B8Mir3YZRXwVV3QNIPhuXVQTiOr+nNCO
FycqBihbNlKGjw048Fqj8VLNKmqMsbOQVXaCSoHVnfgQz8Dkj11aRnBnZriCMLy7
4vECRP+fHiFMyGt2bPZDqfFBRF45XWk=
-----END CERTIFICATE-----
`;

const LEAF = `-----BEGIN CERTIFICATE-----
MIIDIzCCAgugAwIBAgIUcJB3Ea8ymwEDh89cxpGZERJKt4cwDQYJKoZIhvcNAQEL
BQAwHDEaMBgGA1UEAwwRVGVzdCBJbnRlcm1lZGlhdGUwIBcNMjYxMjA4MTczMjE2
WhgPMjEyNjExMTQxNzMyMTZaMBQxEjAQBgNVBAMMCW1haWwudGVzdDCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAMOyDsi+251KfPG/ANJUj6/pqTi33Czy
tIFfWdbRDhEh/i9LDA4+tEBn8ywK65toj62y8Ommp907LUxYamX2tv+9SEs4H4KM
sSFzGokHE9FZeUbwQBW4DYpQHoQUdM7nO80hScp8ICgXlI7k8DruTGSsemSozCF/
zgEQgM/tZrjoYOslk7M8FKsceLd/iKM5EyONJFHujPkLuZSpt1unq5QLcpyKaIoB
tKsOgoEo6LR1wQkBg1IQn1QguPiSF/WEVwhHxWTmcaLloTiP1B1rXYdUlBbELbYc
i7L+SImymWV+PuTETPqc6/uNDxFsrpxOXMzzQrTTCHdPav/nJBZgQl8CAwEAAaNj
MGEwCQYDVR0TBAIwADAUBgNVHREEDTALggltYWlsLnRlc3QwHQYDVR0OBBYEFFma
uF6kBQFp9zG446GJy1cxGqOvMB8GA1UdIwQYMBaAFKB1+1BpZrK/I15+8wzObvWj
Lsq0MA0GCSqGSIb3DQEBCwUAA4IBAQCl+Mv8usp90s2WI5sfuTe9SyUy+kXVbxeD
uU+y1JlBNgwTKqcERDXRo8LgLpvbv4Nsvj/UERk1gezpbyGuLtaQd01zzuLWIKK9
vkqbTt7ZovggJX+nagvgRMbuhVJY4fn5fOgSdedovGFrPtwpd9TGQQzj+IFqZp+G
6pJ7K8bLyNLmdbMkec+loR9rFsfQELXGM94GN/6uuKvVG2fy67NOVST1fY4wPega
ymNzWKNjokX/8IHbrshCrW0eRfFB6MQhh6wc59psVl2Z6fxpb/5ogtCP81qPduKY
l6nZc7DabA9P3BKHeAJ3j+lLdO33R9Im822ATo1ugxH3gjDzOnN9
-----END CERTIFICATE-----
`;

// Signed by ROOT, names mail.test in the Common Name only
const CN_ONLY = `-----BEGIN CERTIFICATE-----
MIIDBTCCAe2gAwIBAgIUFtvPhkIPg2IuC/0tk/UvHdXRQR4wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIwODE3MzIxNloYDzIxMjYx
MTE0MTczMjE2WjAUMRIwEAYDVQQDDAltYWlsLnRlc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCNSH9kWlngkjYPgfrByVULXCa2L8xX5Ydu5g2jFjBG
xlcvtAEcE2D6pBgfPfVCoswc0nWnaF0n7u/q9xipba3PmR3V6ronDrn41Pieq0ri
FqAFzYWPd8lxXwNv6BqqRB0A1KnMEjC/ypGgYzB77ThuTz/BWpYTaNppAlfXsIuZ
cgIZkYzYsnrXw83pISb39PbcoF95cHH0DQSQqJ4C57x3grNxZVYEJGqM8Zp/cM0I
28lXoxbj3ytKqR2J8iMJLWIZzuQZQDX02jx9kwohoE4NL/INuWWMrTO3pMwPOO9c
nBuC7xS0AR6kiZleiHs9MzK+R4DDJwtApA5y/o8Kl47BAgMBAAGjTTBLMAkGA1Ud
EwQCMAAwHQYDVR0OBBYEFD/8ZHT2mE2dTt7JagbRMq+ayYEMMB8GA1UdIwQYMBaA
FGMjThC5JPvtZObG25MLX7D/P7/sMA0GCSqGSIb3DQEBCwUAA4IBAQAsHKofE1k5
2cQ3Eq06bymHzT2cXSyGh7R77QmuaavQ1wnLE8YXAlrC1ypFc+rs3L8qDJVQJTgz
z/T+BLpyDD2/m95931tIrq7HQNjrrXZgKeuT4NtgHI9hOPLXD4u5JUAiX9ICjDoz
lpc0Q/LqhG2gtFBWP3lX+5qTtOAbyUDTvdzL03+p1C5gKhPRUrf98rCMzrHxbe9R
LLuXD49eDPMgODsx+hOEYRjW/N+eD/fCh+P1CBNRrD3Bb7kh0HJJJLug1mqdVo8p
UpYHgS/yYOkr3qDidxxtw0gQOXsbTcoME5TtAJsNXLq3mISht+q5FZfHZEZ02dgY
vNVPrx+XXORQ
-----END CERTIFICATE-----
`;

// Made with plain `openssl req -x509`: self signed, CA:TRUE and no SAN, so they look
// like a CA but are also used as the server certificate
const SELF_SIGNED_DNS = `-----BEGIN CERTIFICATE-----
MIIDCzCCAfOgAwIBAgIUC14O4DGec4jeC/iv9g8ihDkQeMIwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbWFpbC50ZXN0MCAXDTI2MTIxMDE4MzY1N1oYDzIxMjYx
MTE2MTgzNjU3WjAUMRIwEAYDVQQDDAltYWlsLnRlc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQDLq4ESEylUtc1dKd761UfavpXANnU8KOnF+iyasBOG
ld72ag/8uwjFG2UQkcyugZOH77lSQGMMdYI2sgaDbQQCtXlLefq2w+IRN31oXNcj
IsD/NDE7I72Vl5/GkMhpKJBjCegwAayAmbPxPRekH+inFNC66O13nWhwYJnhONj9
mIa5wEac6r/5vbaQFGGTugzurfj6zOG8Vz/BMgss1+9Mlw2AsnfjJ6gyb7M0XEBM
ZbyLLChT32KUkZN/wMY4f7U6U/KAoqzMj6wQwuYGjSWlC57O4lwOU6NpWZcCaPOP
48Yt3vC6PAH0tMhBFJD0PGH3vy7741Cn76CZ7mo11f2dAgMBAAGjUzBRMB0GA1Ud
DgQWBBTzpF3g2uQ4kPkv2gfZ3KcBKg5ybDAfBgNVHSMEGDAWgBTzpF3g2uQ4kPkv
2gfZ3KcBKg5ybDAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQAp
QabJEo667zqQ1eTkGM+La6Lb8ux7UTSaNtgPKTClCR0oNZ4+bcWWAFwLXRWiCMbX
fqK8FJ0fSKS34EnjDYmc3FJhq17GZoiSEVMCzzxsrG9qvCYYa0ZE3UZaYHcQgMma
DY0CxZ78v8Kr6YFKzHYs7nzREiF09Gf2+UwEOKy7KojzD09RSiLXgThi9BEVN+2B
JZX+3s4ReeYiT/U+FiT8zFnN7a2qwifNyVIRh0jdiLmPjkOg9ezKOMtyaoNuQT2y
GYiMDqn/J5DIfZiYkbKJV+iRUaoSwDX1kyE7kK9aCkeuRTTKHc6hM8h0Kic+PmNG
/DOpoT6JuEW89yU0fUss
-----END CERTIFICATE-----
`;

const SELF_SIGNED_WORD = `-----BEGIN CERTIFICATE-----
MIIDDTCCAfWgAwIBAgIUH4vChK5gm3vOmp5Y+EBgcXWV6o0wDQYJKoZIhvcNAQEL
BQAwFTETMBEGA1UEAwwKbWFpbHNlcnZlcjAgFw0yNjEyMTAxODM2NTdaGA8yMTI2
MTExNjE4MzY1N1owFTETMBEGA1UEAwwKbWFpbHNlcnZlcjCCASIwDQYJKoZIhvcN
AQEBBQADggEPADCCAQoCggEBAMbyAOz2ZDvYX90ANKqctNJP8LAFf769iUK/HYHt
KNe7Jq41L1uljxNCNgVKVupYUduwxupt/KukAA1c/YDsEKlMrbZNGiN/yGEfZkJp
XfxU3cXkGOq6l64ZOQJwDLhgsU8YVJUON/vs6dgz+qbkSzFXnBkGk5GjHj+oK/wj
ls54c4cHR2De2W4QxkEv8Ce0xZb9nBhT/wkL75gb6B9qvJ15IgHBWgzbExgEoLCN
dP/otN+ZjS68gNZ+ouGCEHwN8Ykpu8bl4fl9C9RMNuVwYAu7XkD+k/cfTfYt4+rj
DlVAqN3WQfP5x2tH7xW+BRrhMJOoAtz8j4tum3veoJ6xHrcCAwEAAaNTMFEwHQYD
VR0OBBYEFCxIFgpfPPZyFfQz6ypBZqfxEk7CMB8GA1UdIwQYMBaAFCxIFgpfPPZy
FfQz6ypBZqfxEk7CMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEB
AIvjOtPde+WYJP3J7/EU++SjAbAHyCB/vpREkAab9jjcnbBTaTrzPO8LriPL/5Wz
9wsCJHGWWIMMCx5R2nwHBt17ODT5JCn8Mxt2mHSbPwxlEHG5u7AmQUXLv4djrMuF
Vb/nqaVfvM/wKKpWCK12MzKr616B5QoEYqGShwY7BBsMtzulwrzuzEjztIh+FyMI
p4bUshbuLjUjfpZI79YLKyZFQyRJL36ZpRW+4Ts+b0WjLFb6wmppbazT0Rw/YeIs
AhYgiRopaUND7puj+204/1TOtKZ2JNg4zxG5YYhKcxzPjIMlNkeVKaW9l+L1EkEY
vm43WNf5Q/DBFP5Mr9Vp4hU=
-----END CERTIFICATE-----
`;

const SELF_SIGNED_IP = `-----BEGIN CERTIFICATE-----
MIIDCTCCAfGgAwIBAgIUbNVW4GHuCIDQmoQ1AK9BJe2Ko0EwDQYJKoZIhvcNAQEL
BQAwEzERMA8GA1UEAwwIMTAuMC4wLjUwIBcNMjYxMjEwMTgzNjU3WhgPMjEyNjEx
MTYxODM2NTdaMBMxETAPBgNVBAMMCDEwLjAuMC41MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEA16BtdrgwOP9EpfTg+Bdz5QYqNo3SXB/Lhazju7TK5R/6
eEpyW5TeRbiGeRUtNMtBWgWJJ/qYNwVHuq9ZcS415jkxB9yFtzmcrmHLMKyL96I7
HbvQe9uivJj201e8OGnyYGOF3abC3m0nWT4I3a6PzG1VfwXLyKWtKiXx7Iitl6Xl
nCWSWnZ0YDZmvOakuAC6pHa4DHvhgtdzgT6zHMTKmcEpdwaBCt6bB6Z5PZe20tDx
J3AUF45oHMHWWz+le9+qrXIKcEpFj2o9ggdvyTHXySN9WHmdwP5K+jg04MBlVOt2
cGuTgHj9KDyvXWZb3U5P2BMfbtpvamnKGCcKD5tiVwIDAQABo1MwUTAdBgNVHQ4E
FgQUvl7CHzRXt6BZOLi0D6h4qbB73wAwHwYDVR0jBBgwFoAUvl7CHzRXt6BZOLi0
D6h4qbB73wAwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEArKuK
cBOvRs8Lj/YanVF5ImcCuKv5IFcjqPXSQpWA9qRt7PH3TIc6KcDNEZr0vZyCra3V
8WW8NmzknAjbBfdhxZvbLQSZA0MNmH0xLFfxvhcCPEH5ha5qUJEF6bI4/TEVLQpd
cal8MukmTj2lF0zsiPOdaKFQOLFzkpYjivbVUxhz/DZdNyGzPI2uEcPGTH2vhWyB
3npnjnPeLXB7+pbGaw1P4dZQ+sP9RgUwXvbmH3QHy4K5ljRkHPiad1TyQfRh6O5r
BhA0sI58CiRu2F98R4z2Dz8uNworCGTvckk+/fcV6CDhH02vxwmWNnH1S5ujgo5F
scIfuxmITisyHwc3DQ==
-----END CERTIFICATE-----
`;

// An intermediate CA, CN=ca.internal, signed by a root that is not included
const HOST_NAMED_INTERMEDIATE = `-----BEGIN CERTIFICATE-----
MIIDEDCCAfigAwIBAgIUBQW0O5fQM2110wBDxRv44E9c+w4wDQYJKoZIhvcNAQEL
BQAwFzEVMBMGA1UEAwwMQWNtZSBSb290IENBMCAXDTI2MTIxMDE4MzY1N1oYDzIx
MjYxMTE2MTgzNjU3WjAWMRQwEgYDVQQDDAtjYS5pbnRlcm5hbDCCASIwDQYJKoZI
hvcNAQEBBQADggEPADCCAQoCggEBAOnzqzZQkqHksDmFyg+OKm5hOYd0plONaeo9
3L3f8zvGi/z7MngHWr43c8p9kqWyvRJSfhm5r5gkNicHNB7xX2ZkEDqeeXHCg3d7
KUQi45kcIITQB0f2iKXBP1YETPydjkdqPxaXO37HesU3lJ/YHoc6VJIp1gKKEfKg
q+vFkpGJD6zANDFzb8nhvKGMaXilUk359W9SQ9ltO94H86qMXrSYQXiBD87vjDg3
F1THszDN9AlgrW9Z0GrSmwJlwqwL0fu8XA/RHc4qkVzfyYTjQz3iyKsGQShACpb1
dHYKYatoZGjoZqFd0qO4ugQ4CBYb95mBnKSGnRwsdvtVl19xCnECAwEAAaNTMFEw
DwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUz/+Pn/UMc9mPwWFN8Y8ZqQrCqDEw
HwYDVR0jBBgwFoAUE1loi6ZEBUg8rf7g6H0w/yaLg6kwDQYJKoZIhvcNAQELBQAD
ggEBALABlQOXtkmyk1zeww7oV/g2kBAWpPWSr4tv75BMm0EGXRGt+lLpEXD7NpSP
qMhpmRf5P3fs/WlqFnFGKK5KrTIrlPbfNC9WcCuCst2l+4HhEngl7Gs9dySSal8q
f+RrMQSxWRr62k9ggh68V8su52dEllis5ljXnvTVsgd2hyC+b9ahFoFqS/LOerWL
SEWeouakG+8gmTNlFYoVZSYzMLTD0vZKTa+N/4xHj4d6XR5IAY8UQW2Lsno+sTXh
k5NyJ/OFdP0PMhGpTh3P60hHNGHZyOYLZbR0UA/f8GBX/NxPbEO8fevGQvlwITMV
9IgMzKK1bQY8iATkSiRMKb2rT68=
-----END CERTIFICATE-----
`;

// Self signed CA:TRUE without SAN, with a Key Usage that allows signing certificates
const SIGNING_CA_ONE_WORD = `-----BEGIN CERTIFICATE-----
MIIDIzCCAgugAwIBAgIUXWh7a0FoHompa2MI+J2BvvWhI3kwDQYJKoZIhvcNAQEL
BQAwGDEWMBQGA1UEAwwNVGVzdFNpZ25pbmdDQTAgFw0yNjEyMTAxOTQ2MzlaGA8y
MTI2MTExNjE5NDYzOVowGDEWMBQGA1UEAwwNVGVzdFNpZ25pbmdDQTCCASIwDQYJ
KoZIhvcNAQEBBQADggEPADCCAQoCggEBAPGs0K54W2kGCthKSfOMWGdmQpgFfVtw
Ak2xuoIEDKLVlCKerJfWQla4Nm/70YXMa48u49dqIRpfO1moyqykr4KEvleRHdS+
Nx6WDwUbbixB7S+HiEHadPYgDxF1b3IsKRQ6aASble9KTtt7U4KfeRi04ytY/GEY
smQyaVsAoqxWrHJ0rMqjKClypKSrEWrjB7rGuH77Z52wlLjkZHTIWZ6Wde8WODOY
jE+DT3CsJ1B4xxb8UB9s28qhmasu2zGFYVh+EKwUp6vvr1vRSRERD9HfeFga/z1J
bfNQP8yauYO40pDaBYFS0nrU8BNLSVgbD+Wt7FVw83Wd8uMJQRbYr+8CAwEAAaNj
MGEwHQYDVR0OBBYEFH3D+aUZDZE//fR5/VaT8DO8cNccMB8GA1UdIwQYMBaAFH3D
+aUZDZE//fR5/VaT8DO8cNccMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQD
AgEGMA0GCSqGSIb3DQEBCwUAA4IBAQB6qsSLsOM9OD+kDdtegxs1z//wNRyV5nWU
AYcvLDPSI86c+zZz8z5NKhxg3LRERTShJ6JmLVJN50VTYLqv4XVRx03yq7zLw/nV
XYz82i8mprqrPlZnQtmglyq1aq7/fH3nBI/1xoTdT+m3Isj4nlZBfaQxLVHPv7L3
QQjV9DNOXJiQFAc2BnKZCUroNm+50JEJdaf6qY/ScETBL6h+Xd4ZsPU3dMk1hs5T
9xpkAI8oHOIW6mT/PNzUpRNL1RxAM1BS1RslGTzZEXCcP/L6fbeE6JYfBKVYo8qt
PwVBmQpGdeRB7fb9tmyrS+4m4mwKv42d4KhJQgCkZuov1mrzQj1m
-----END CERTIFICATE-----
`;

// Self signed CA:TRUE without SAN, CN=mail.test, with server Key Usage only. OpenSSL
// does not count it as a CA, as it may not sign certificates
const SERVER_KEY_USAGE = `-----BEGIN CERTIFICATE-----
MIIDGzCCAgOgAwIBAgIUPUrYG4t5aPYinMF6qTF8iriBvCIwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbWFpbC50ZXN0MCAXDTI2MTIxMDE5NDYzOVoYDzIxMjYx
MTE2MTk0NjM5WjAUMRIwEAYDVQQDDAltYWlsLnRlc3QwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCio9hvnCi1I7GhXpMh1E6DGyEEpgduEEh4J9tJcg7b
n0yl1O+g41ZEwWlBvZEMvsJKwZoHMklRcX+tu8/G1av1knZ5XSmR6M5vv0y5R7BT
6Ibvvz3cFoH4EtpkVoM+NvE0XgUaECxxyY8D/lzyheLLPIXH8+miJQXA10kZYH56
29MjX6tEgpVfrDY4N/F9uPcfmfmtSqoBklnhcnJhwcc4adbtti0EKeOXRvBMrL02
WOnCkoZeC2ZLLVw/480e92aVgTIhT6uabsrVpSYv8tZyDz9t9XQn5nzDXdEhn3Nq
IVtmmKegUcBxk4m49JDxwZj/h2EKaO3BCgkuVx7NIEcVAgMBAAGjYzBhMB0GA1Ud
DgQWBBQl2M9kpGr6ecO6hWfCbcRcG8o2pTAfBgNVHSMEGDAWgBQl2M9kpGr6ecO6
hWfCbcRcG8o2pTAPBgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIFoDANBgkq
hkiG9w0BAQsFAAOCAQEAB+OvW09gPjuna4Sp4rk7OAwlMFNh52WoJD/qBmT59kvh
EfX8RflNF+/t43nd/Wa38ojZObVFR/SGrnteTc09JsKLrbqvvGQpOhYU2YxqyIYy
g/9Bl0Fag6Ka5oq6dmnH7MpqGxMx6kO6U8hix6AdDvmeYc1g7jr+aImHQIj6YRMF
O7oje8CVHXbRI3wea0a7IoAP2OqJwwxu6xoQEvChpXEtw+QJ0sPZV41M+eVog6ds
E8ttEn2pGF2O5onXExd1xYIv1z/8GYyb69QjKzgWeHWlPteA0GZmKFLhRQq9pOGP
As+f3FfaWTERmJHqF+wFxTH74Bp9HHX2rJawiGzMjw==
-----END CERTIFICATE-----
`;

describe("normalizeSmtpCaCertificate", () => {
	test("keeps only the certificate blocks", () => {
		const result = normalizeSmtpCaCertificate(`some text\n${CA}\nmore\n${SERVER}`);

		expect(result).toBe(CA + SERVER);
	});

	test.each([
		["a private key", `${CA}-----BEGIN PRIVATE KEY-----`, "private key"],
		["text without a certificate", "hello", "No PEM certificate"],
		["an empty string", "", "No PEM certificate"],
		[
			"a damaged certificate",
			"-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
			"could not be read",
		],
	])("rejects %s", (_name, input, message) => {
		expect(() => normalizeSmtpCaCertificate(input)).toThrow(message);
	});
});

describe("getSmtpTrustedCertificates", () => {
	test("keeps the default CAs next to the custom one", () => {
		const result = getSmtpTrustedCertificates(CA);

		expect(result.length).toBeGreaterThan(1);
		expect(result.at(-1)).toBe(CA);
	});

	test("uses the bundled CAs where Node cannot list the defaults", () => {
		const original = tls.getCACertificates;
		Object.assign(tls, { getCACertificates: undefined });

		try {
			expect(getSmtpTrustedCertificates(CA)).toEqual([...tls.rootCertificates, CA]);
		} finally {
			Object.assign(tls, { getCACertificates: original });
		}
	});
});

describe("describeSmtpCaCertificate", () => {
	test("describes a CA without host warnings", () => {
		const [info] = describeSmtpCaCertificate(CA, "smtp.example.com");

		expect(info).toMatchObject({
			subject: "CN=Test CA",
			expired: false,
			needsIssuer: false,
			hostMismatch: null,
		});
	});

	test("warns when a server certificate is added without its CA", () => {
		const [info] = describeSmtpCaCertificate(SERVER, "mail.test");

		expect(info.needsIssuer).toBe(true);
	});

	test.each([
		["an unrelated CA next to a server certificate", SERVER + ROOT, [true, false]],
		["an intermediate without its root", INTERMEDIATE, [true]],
		["a chain without its root", LEAF + INTERMEDIATE, [true, true]],
		["a complete chain", LEAF + INTERMEDIATE + ROOT, [false, false, false]],
	])("checks the issuers of %s", (_name, pem, needsIssuer) => {
		const result = describeSmtpCaCertificate(pem, null);

		expect(result.map((info) => info.needsIssuer)).toEqual(needsIssuer);
	});

	test.each([
		["mail.test", null],
		["other.test", "certain"],
	])("checks the SMTP host %s against a Common Name", (host, hostMismatch) => {
		const [info] = describeSmtpCaCertificate(CN_ONLY, host);

		expect(info.hostMismatch).toBe(hostMismatch);
	});

	test.each([
		["mail.test", null],
		["127.0.0.1", null],
		["other.test", "certain"],
		["10.0.0.1", "certain"],
	])("checks the SMTP host %s against the certificate", (host, hostMismatch) => {
		const [, server] = describeSmtpCaCertificate(CA + SERVER, host);

		expect(server.hostMismatch).toBe(hostMismatch);
	});

	test.each([
		["a host name", SELF_SIGNED_DNS, "mail.test", null],
		["a host name", SELF_SIGNED_DNS, "other.test", "possible"],
		["a single word", SELF_SIGNED_WORD, "mailserver", null],
		["a single word", SELF_SIGNED_WORD, "mail.test", "possible"],
		// TLS never matches an IP address against the Common Name
		["an IP address", SELF_SIGNED_IP, "10.0.0.5", "possible"],
	])(
		"checks a self signed CA named after %s against the SMTP host %s",
		(_name, pem, host, hostMismatch) => {
			const [info] = describeSmtpCaCertificate(pem, host);

			expect(info.hostMismatch).toBe(hostMismatch);
		},
	);

	test("checks the SMTP host against a CA:TRUE certificate that may not sign", () => {
		const [info] = describeSmtpCaCertificate(SERVER_KEY_USAGE, "other.test");

		expect(info.hostMismatch).toBe("certain");
	});

	test.each([
		["a CA named in free text", CA],
		["an intermediate CA named after a host", HOST_NAMED_INTERMEDIATE],
		["a one word CA that may sign certificates", SIGNING_CA_ONE_WORD],
	])("does not check the SMTP host against %s", (_name, pem) => {
		const [info] = describeSmtpCaCertificate(pem, "other.test");

		expect(info.hostMismatch).toBeNull();
	});

	test("flags an expired certificate", () => {
		jest.useFakeTimers().setSystemTime(new Date("2200-01-01"));

		expect(describeSmtpCaCertificate(CA, null)[0].expired).toBe(true);

		jest.useRealTimers();
	});

	test("returns nothing for a missing or damaged value", () => {
		expect(describeSmtpCaCertificate(null, "mail.test")).toEqual([]);
		expect(
			describeSmtpCaCertificate(
				"-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----",
				"mail.test",
			),
		).toEqual([]);
	});
});
