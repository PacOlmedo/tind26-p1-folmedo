#!/usr/bin/env bash
# Despliega backend + panel. Uso:
#   ./deploy.sh                      (la primera vez hace "sam deploy --guided")
#   ./deploy.sh crear-usuario correo@universidad.mx
set -euo pipefail
cd "$(dirname "$0")"
STACK="${STACK:-alertas-examenes}"

salida() {
  aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}

if [[ "${1:-}" == "crear-usuario" ]]; then
  aws cognito-idp admin-create-user --user-pool-id "$(salida UserPoolId)" \
    --username "$2" --user-attributes Name=email,Value="$2" Name=email_verified,Value=true \
    --desired-delivery-mediums EMAIL
  echo "Se envió una contraseña temporal a $2"
  exit 0
fi

echo "==> Pruebas"
(cd backend && npm test)

echo "==> Backend (SAM)"
cd backend
sam build
if [[ -f samconfig.toml ]]; then sam deploy; else sam deploy --guided --stack-name "$STACK"; fi
cd ..

echo "==> Panel de coordinación"
cat > admin/config.js <<EOF
window.CONFIG = {
  apiUrl: '$(salida ApiUrl)',
  region: '$(salida Region)',
  clientId: '$(salida ClientId)',
  zona: 'America/Mexico_City',
  offsetUtc: '-06:00',
};
EOF
aws s3 sync admin/ "s3://$(salida BucketPanel)/" --delete --exclude config.example.js
aws cloudfront create-invalidation --distribution-id "$(salida DistribucionId)" --paths '/*' >/dev/null

echo
echo "Listo."
echo "  Panel:   $(salida PanelUrl)"
echo "  API:     $(salida ApiUrl)   <- pégala en app/config.js"
echo "  Crear acceso: ./deploy.sh crear-usuario coordinacion@tu-universidad.mx"
