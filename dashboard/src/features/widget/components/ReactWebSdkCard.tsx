import { Alert } from '../../../components/ui/Alert';
import { Badge } from '../../../components/ui/Badge';
import { Card, CardBody, CardHeader } from '../../../components/ui/Card';
import { Icon } from '../../../components/ui/Icons';

interface ReactWebSdkCardProps {
  businessName: string;
  isOwner: boolean;
}

/**
 * Dedicated React Web SDK integration card on the Web Apps page.
 * Displays honest Coming Soon status without inventing unimplemented APIs or fake connections.
 */
export function ReactWebSdkCard({ businessName, isOwner }: ReactWebSdkCardProps) {
  return (
    <Card>
      <CardHeader
        title={
          <span className="web-integration__title">
            <span className="web-integration__icon" aria-hidden="true">
              <Icon name="code" size={18} />
            </span>
            <span>React Web SDK</span>
          </span>
        }
        subtitle={`Embeddable React and Next.js SDK for ${businessName} using browser session authentication.`}
        actions={<Badge tone="warning">Coming Soon</Badge>}
      />
      <CardBody className="widget-details">
        <dl className="widget-details__grid">
          <div className="widget-details__item">
            <dt>Integration name</dt>
            <dd>React Web SDK</dd>
          </div>
          <div className="widget-details__item">
            <dt>Platform</dt>
            <dd>React / Next.js</dd>
          </div>
          <div className="widget-details__item">
            <dt>Authentication</dt>
            <dd>Browser session</dd>
          </div>
          <div className="widget-details__item">
            <dt>Public App ID format</dt>
            <dd>
              <code>wa_...</code>
            </dd>
          </div>
          <div className="widget-details__item">
            <dt>Allowed website origins</dt>
            <dd>Configured per app when Web SDK registration opens</dd>
          </div>
          <div className="widget-details__item">
            <dt>Integration status</dt>
            <dd>
              <Badge tone="warning">Coming Soon</Badge>
            </dd>
          </div>
        </dl>

        <section className="widget-details__embed" aria-labelledby="react-web-sdk-setup-heading">
          <div className="widget-details__embed-heading">
            <div>
              <h3 id="react-web-sdk-setup-heading">Setup instructions</h3>
              <p>
                The React Web SDK npm package is currently in development and not yet published.
                Use the Chat Widget script tag above for live website deployments today.
              </p>
            </div>
          </div>
          <ol className="web-integration__steps">
            <li>Register a React Web SDK app for this business to receive a <code>wa_...</code> Public App ID and configure allowed website origins.</li>
            <li>Install the React Web SDK package in your React or Next.js application once published.</li>
            <li>Initialize the SDK with your <code>wa_...</code> Public App ID to connect visitors over a browser session.</li>
          </ol>
          {!isOwner && (
            <Alert tone="info">
              Business owner permission is required to register and manage React Web SDK integrations when available.
            </Alert>
          )}
        </section>
      </CardBody>
    </Card>
  );
}
